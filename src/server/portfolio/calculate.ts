import { addDays } from "../calendar";
import { Decimal } from "../decimal";
import { displayCurrency, type cashFlowCategory } from "../db/schema";

export type FlowCategory = (typeof cashFlowCategory.enumValues)[number];

export const DISPLAY_CURRENCIES = displayCurrency.enumValues;
export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];
/** 同一笔钱用三种显示货币各算一遍。先换算再计算，所以收益包含汇率影响。 */
export type Amounts = Record<DisplayCurrency, Decimal>;

export const mapAmounts = (compute: (currency: DisplayCurrency) => Decimal): Amounts => ({
  USD: compute("USD"),
  CNY: compute("CNY"),
  HKD: compute("HKD"),
});
const ZERO = mapAmounts(() => new Decimal(0));
const add = (a: Amounts, b: Amounts) => mapAmounts((c) => a[c].plus(b[c]));
const subtract = (a: Amounts, b: Amounts) => mapAmounts((c) => a[c].minus(b[c]));
const isZero = (amounts: Amounts) => DISPLAY_CURRENCIES.every((c) => amounts[c].isZero());
const sum = (items: Iterable<Amounts>) => [...items].reduce(add, ZERO);

/** 资产在哪里。钱包和每个 DeFi 仓位分别计算收益，普通持仓的 groupKey 为空。 */
export interface Place {
  instrumentId: number;
  groupKey: string | null;
}
export const placeKey = ({ instrumentId, groupKey }: Pick<DailyRow, "instrumentId" | "groupKey">) =>
  `${instrumentId}:${groupKey ?? ""}`;

/** 某天结束时有效的快照。 */
export interface DayState<Holding> {
  takenAt: Date;
  /** 同一处可能有两条，例如同一代币的存款和借款。 */
  holdings: Holding[];
}

export interface CalculationInput<Holding> {
  days: string[];
  /** 有新快照的日子。没有出现的日子沿用前一天。 */
  states: Map<string, DayState<Holding>>;
  /** 第一天之前的状态。为空表示账户从这里开始。 */
  opening: DayState<Holding> | undefined;
  /** 按某天的价格给持仓估值。没有价格时返回 undefined。 */
  value: (holding: Holding, state: DayState<Holding>, day: string) => Amounts | undefined;
  /** 平台记录的出入金，算作收益的不在内。为空表示平台不提供记录，改为按持仓变化推算。 */
  platformFlows: { transfer: Map<string, Amounts>; existing: Map<string, Amounts> } | undefined;
  /** 推算出的出入金默认归到哪一类。 */
  inferredAs: FlowCategory;
  /** 用户对推算结果的更正。 */
  categories: Map<string, FlowCategory>;
}

export interface DailyRow {
  day: string;
  /** 为空表示账户层面的差额。 */
  instrumentId: number | null;
  groupKey: string | null;
  value: Amounts;
  netFlow: Amounts;
  gain: Amounts;
  /** 净流入里属于已有资产的部分，只出现在账户层面的那一行。 */
  existing: Amounts;
}

export interface DerivedFlow {
  day: string;
  source: "initial" | "inferred";
  category: FlowCategory;
  amount: Amounts;
}

/** 买卖抵消后剩下的零头小于成交额的这个比例时，视为手续费和价差。存入 DeFi 仓位也一样，零头是 gas 费。 */
const FEE_RATIO = 0.01;

/**
 * 逐日计算资产、净入金和收益。
 *
 * 把昨天的持仓按今天的价格重新估值：和昨天的差是收益，和今天持仓的差是流入。
 * 每一行都满足：昨天 + 净流入 + 收益 = 今天。
 */
export function calculateDays<Holding extends Place>(input: CalculationInput<Holding>) {
  const rows: DailyRow[] = [];
  const derived: DerivedFlow[] = [];
  let previous = input.opening;

  const places = new Map<string, Place>();
  const valueAll = (state: DayState<Holding> | undefined, day: string) => {
    const totals = new Map<string, Amounts>();
    for (const holding of state?.holdings ?? []) {
      const key = placeKey(holding);
      places.set(key, holding);
      const value = input.value(holding, state!, day) ?? ZERO;
      totals.set(key, add(totals.get(key) ?? ZERO, value));
    }
    return totals;
  };

  // 期初值按第一天的前一天估值，和前一次计算的期末一致。
  let before = input.days[0]
    ? valueAll(previous, addDays(input.days[0], -1))
    : new Map<string, Amounts>();

  for (const day of input.days) {
    const current = input.states.get(day) ?? previous;
    if (!current) continue;
    const isFirst = previous === undefined;
    const after = valueAll(current, day);
    const held = current === previous ? after : valueAll(previous, day);

    const flows: Amounts[] = [];
    for (const key of new Set([...before.keys(), ...held.keys(), ...after.keys()])) {
      const [start, revalued, end] = [before, held, after].map(
        (values) => values.get(key) ?? ZERO,
      ) as [Amounts, Amounts, Amounts];
      const netFlow = subtract(end, revalued);
      const gain = subtract(revalued, start);
      flows.push(netFlow);
      if (![end, netFlow, gain].every(isZero)) {
        const { instrumentId, groupKey } = places.get(key)!;
        rows.push({ day, instrumentId, groupKey, value: end, netFlow, gain, existing: ZERO });
      }
    }

    const moved = sum(flows);
    const transferred = input.platformFlows?.transfer.get(day) ?? ZERO;
    let existing = input.platformFlows?.existing.get(day) ?? ZERO;
    let external = add(transferred, existing);
    const corrected = input.categories.get(day);
    const amount = subtract(moved, external);
    // 第一天的资产比当天入金还少，说明账户是从零开始的，少的是当天的费用和亏损。
    const isNew = isFirst && !corrected && amount.USD.isNegative() && !moved.USD.isNegative();
    if (isFirst && !isNew) {
      // 接入时的持仓是本来就有的。同一天平台记录的入金已经包含在里面，不重复计算。
      const category = corrected === "transfer" ? "transfer" : "existing";
      derived.push({ day, source: "initial", category, amount });
      if (category === "existing") existing = add(existing, amount);
      external = moved;
    } else if (!input.platformFlows && !isFee(flows, moved)) {
      const category = corrected ?? input.inferredAs;
      derived.push({ day, source: "inferred", category, amount: moved });
      if (category !== "income") external = moved;
      if (category === "existing") existing = moved;
    }
    const netFlow = subtract(external, moved);
    if (!isZero(netFlow) || !isZero(existing)) {
      const gain = subtract(ZERO, netFlow);
      rows.push({ day, instrumentId: null, groupKey: null, value: ZERO, netFlow, gain, existing });
    }

    before = after;
    previous = current;
  }
  return { rows, derived: derived.filter((flow) => !isZero(flow.amount)) };
}

/** 成交额是买入和卖出中较小的一边。只有单边变化时成交额为零，说明不是买卖。 */
function isFee(flows: Iterable<Amounts>, net: Amounts) {
  let bought = new Decimal(0);
  let sold = new Decimal(0);
  for (const { USD } of flows) {
    if (USD.isPositive()) bought = bought.plus(USD);
    else sold = sold.minus(USD);
  }
  return net.USD.abs().lt(Decimal.min(bought, sold).times(FEE_RATIO));
}
