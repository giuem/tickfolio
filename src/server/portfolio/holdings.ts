import { and, desc, eq, inArray, lt, lte, sql, type SQL } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays, startOfDay, toDay } from "../calendar";
import { accounts, dailyValues, instruments, positions, snapshots } from "../db/schema";
import { Decimal } from "../decimal";
import { expectedPriceDay } from "../prices/sessions";
import { type DisplayCurrency, placeKey } from "./calculate";
import { categoryOf } from "./category";
import { type Dimension, groupKeys, groupLabel, OTHER, TOP_ASSETS } from "./dimensions";
import { loadIncomes, splitUnassigned } from "./incomes";
import { MarketData } from "./market-data";
import { getPeriod, type Period } from "./performance";
import { inScope, type Scope } from "./scope";

/** 昨天的金额 + dayFlow + dayGain = value。 */
interface Figures {
  value: Decimal;
  dayFlow: Decimal;
  dayGain: Decimal;
  /** 累计收益。 */
  gain: Decimal;
}

/** 某个账户在某一处的某个资产。instrumentId 为空的是账户层面的差额。 */
interface PlacedFigures extends Figures {
  accountId: number;
  instrumentId: number | null;
  groupKey: string | null;
}

const ZERO = new Decimal(0);

function addUp(items: readonly Figures[]): Figures {
  const total = (field: keyof Figures) => items.reduce((sum, item) => sum.plus(item[field]), ZERO);
  return {
    value: total("value"),
    dayFlow: total("dayFlow"),
    dayGain: total("dayGain"),
    gain: total("gain"),
  };
}

const ratio = (part: Decimal, whole: Decimal) =>
  whole.isZero() ? null : part.div(whole.abs()).toDecimalPlaces(6).toString();

const decimal = (value: string) => new Decimal(value);

/**
 * 每个账户在每一处的每个资产：through 当天的金额和收益，以及累计收益。
 * 第一天的金额是期初，所以那天的收益不计入，和 getPerformance 一致。
 * 要读全部每日数据，所以同一个页面需要的其他合计放在 extra 里一起算。
 */
export async function loadFigures<Extra extends Record<string, SQL>>(
  tx: Transaction,
  currency: DisplayCurrency,
  { first, through }: Period,
  scope: Scope,
  extra: Extra,
) {
  const { accountId, instrumentId, groupKey, date, value, netFlow, gain } = dailyValues;
  const isLast = sql`${date} = ${through}`;
  const afterFirst = sql`${date} > ${first}`;
  return tx
    .select({
      accountId,
      instrumentId,
      groupKey,
      value: sql`coalesce(sum(${value}) filter (where ${isLast}), 0)`.mapWith(decimal),
      dayFlow: sql`coalesce(sum(${netFlow}) filter (where ${isLast}), 0)`.mapWith(decimal),
      dayGain: sql`coalesce(sum(${gain}) filter (where ${isLast} and ${afterFirst}), 0)`.mapWith(
        decimal,
      ),
      gain: sql`coalesce(sum(${gain}) filter (where ${afterFirst}), 0)`.mapWith(decimal),
      ...extra,
    })
    .from(dailyValues)
    .where(and(eq(dailyValues.currency, currency), lte(date, through), inScope(accountId, scope)))
    .groupBy(accountId, instrumentId, groupKey);
}

/** 每个账户在某天结束时的持仓。 */
function loadPositions(tx: Transaction, day: string, scope: Scope) {
  const newest = tx
    .select({ id: snapshots.id, takenAt: snapshots.takenAt })
    .from(snapshots)
    .where(
      and(eq(snapshots.accountId, accounts.id), lt(snapshots.takenAt, startOfDay(addDays(day, 1)))),
    )
    .orderBy(desc(snapshots.takenAt), desc(snapshots.id))
    .limit(1)
    .as("newest");
  return tx
    .select({
      accountId: accounts.id,
      takenAt: newest.takenAt,
      instrumentId: positions.instrumentId,
      quantity: positions.quantity,
      amount: positions.amount,
      amountCurrency: positions.amountCurrency,
      unitCost: positions.unitCost,
      groupKey: positions.groupKey,
    })
    .from(accounts)
    .innerJoinLateral(newest, sql`true`)
    .innerJoin(positions, eq(positions.snapshotId, newest.id))
    .where(inScope(accounts.id, scope))
    .orderBy(positions.id);
}

type Position = Awaited<ReturnType<typeof loadPositions>>[number];

/** DeFi 仓位的名称，包括已经退出的。改过名的用最近的。 */
export async function loadGroupNames(tx: Transaction, ids: number[], keys: string[]) {
  const wanted = sql<string>`wanted.key`;
  // 每次更新都会写一份全部仓位，所以逐个仓位取最后一条，不把历史都读出来。
  const newest = tx
    .select({ name: positions.groupName })
    .from(positions)
    .where(and(eq(positions.groupKey, wanted), inArray(positions.instrumentId, ids)))
    .orderBy(desc(positions.id))
    .limit(1)
    .as("newest");
  const rows = await tx
    .select({ key: wanted, name: newest.name })
    .from(sql`unnest(${sql.param(keys)}::text[]) as wanted(key)`)
    .crossJoinLateral(newest);
  return new Map(rows.map(({ key, name }) => [key, name]));
}

/** 需要向用户说明的估值方式。 */
export type PriceNote =
  | { kind: "missing" }
  | { kind: "amount_only" }
  | { kind: "old"; day: string };

/** 一种代币的数量、单价和金额，负债为负。 */
export interface Leg {
  symbol: string;
  /** 没有价格时为空。 */
  value: Decimal | null;
  /** 只填了金额时为空。 */
  quantity: Decimal | null;
  /** 用资产的计价货币，和持有多少无关，所以隐藏金额时也照常显示。现金没有单价。 */
  price: { value: string; currency: string } | null;
  /** 总成本，用 price 的货币。平台没有给出，或者没有价格时为空。 */
  cost: Decimal | null;
}

/** 某个账户在某一处持有的某个资产。 */
export interface Lot extends Figures {
  accountId: number;
  instrument: typeof instruments.$inferSelect;
  group: { key: string; name: string } | null;
  note: PriceNote | null;
  /** 存款和借款是同一种代币时有两条。 */
  legs: Leg[];
}

function describePrice(
  { instrumentId, quantity }: Position,
  { kind }: Lot["instrument"],
  market: MarketData,
  through: string,
  today: string,
): PriceNote | null {
  if (quantity === null) return { kind: "amount_only" };
  const asOf = kind === "cash" ? undefined : market.quote(instrumentId, through)?.asOf;
  const day = asOf && toDay(asOf);
  return day && day < expectedPriceDay(kind, today) ? { kind: "old", day } : null;
}

/** 用 loadFigures 取过的合计，传进来就不再重复读。 */
type Loaded = { period: Period; figures: PlacedFigures[] };

/** 每个账户在每一处的每个资产，包括已经清仓的。金额和收益都来自每日数据。 */
export async function loadLots(
  tx: Transaction,
  currency: DisplayCurrency,
  scope?: Scope,
  loaded?: Loaded,
) {
  const today = toDay(new Date());
  const period = loaded?.period ?? (await getPeriod(tx, scope));
  const through = period?.through ?? today;
  const figures: PlacedFigures[] =
    loaded?.figures ?? (period ? await loadFigures(tx, currency, period, scope, {}) : []);
  const held = await loadPositions(tx, through, scope);
  const names = await tx.select({ id: accounts.id, name: accounts.name }).from(accounts);
  const accountName = new Map(names.map(({ id, name }) => [id, name]));
  const ids = [...new Set([...figures, ...held].flatMap((row) => row.instrumentId ?? []))];
  const instrumentRows = await tx.select().from(instruments).where(inArray(instruments.id, ids));
  const instrumentOf = new Map(instrumentRows.map((row) => [row.id, row]));
  const market = await MarketData.load(
    tx,
    ids,
    through,
    today,
    held.map((row) => row.amountCurrency),
  );

  const keyOf = (row: PlacedFigures | Position) => `${row.accountId}/${placeKey(row)}`;
  const positionsOf = Map.groupBy(held, keyOf);
  const figuresOf = new Map(figures.map((row) => [keyOf(row), row]));
  const groupKeys = new Set([...figures, ...held].flatMap((row) => row.groupKey ?? []));
  const groupNames = groupKeys.size > 0 ? await loadGroupNames(tx, ids, [...groupKeys]) : undefined;
  const groupOf = (key: string | null) =>
    key === null ? null : { key, name: groupNames?.get(key) ?? key };
  const openGroups = new Set(held.map((row) => row.groupKey && `${row.accountId}/${row.groupKey}`));

  const lots: Lot[] = [];
  /** 金额已经为零，只留下收益的资产。 */
  const cleared: Lot[] = [];
  for (const row of figures) {
    if (row.instrumentId === null || positionsOf.has(keyOf(row))) continue;
    const instrument = instrumentOf.get(row.instrumentId)!;
    const lot = { ...row, instrument, group: groupOf(row.groupKey), note: null };
    if (!row.value.isZero()) {
      // 刚写入新快照、还没有重算完时，已经卖掉的资产还有金额，先当作持有。
      const { symbol } = instrument;
      lots.push({
        ...lot,
        legs: [{ symbol, value: row.value, quantity: null, price: null, cost: null }],
      });
    } else if (row.groupKey && openGroups.has(`${row.accountId}/${row.groupKey}`)) {
      // 还清的借款、领走的奖励，收益仍属于还开着的仓位。
      lots.push({ ...lot, legs: [] });
    } else {
      cleared.push({ ...lot, legs: [] });
    }
  }
  for (const [key, places] of positionsOf) {
    const { accountId, instrumentId, groupKey } = places[0]!;
    const instrument = instrumentOf.get(instrumentId)!;
    const quote = instrument.kind === "cash" ? undefined : market.quote(instrumentId, through);
    const legs = places.map(({ takenAt, amountCurrency, unitCost, ...place }): Leg => {
      const quantity = place.quantity === null ? null : new Decimal(place.quantity);
      const amount = place.amount === null ? null : new Decimal(place.amount);
      const holding = { instrumentId, quantity, amount, amountCurrency };
      return {
        symbol: instrument.symbol,
        value: market.value(holding, takenAt, through, currency) ?? null,
        // 和估值一样换算到价格那一刻，拆股前后都满足数量 × 单价 = 金额。
        quantity:
          quantity && quote
            ? market.quantityAt(instrumentId, quantity, takenAt, quote.asOf)
            : quantity,
        price:
          quantity && quote ? { value: quote.price.toString(), currency: quote.currency } : null,
        // 用快照那一刻的数量，所以拆股不影响总成本。
        cost:
          quantity && unitCost && quote?.currency === instrument.currency
            ? quantity.times(unitCost)
            : null,
      };
    });
    lots.push({
      ...(figuresOf.get(key) ?? addUp([])),
      accountId,
      instrument,
      group: groupOf(groupKey),
      note: legs.some((leg) => leg.value === null)
        ? { kind: "missing" }
        : describePrice(places[0]!, instrument, market, through, today),
      legs,
    });
  }

  const total = addUp(figures);
  const describe = (items: readonly Figures[]) => {
    const sum = addUp(items);
    return {
      value: sum.value,
      share: ratio(sum.value, total.value) ?? "0",
      dayGain: sum.dayGain,
      /** 今日涨跌幅。昨天没有持有时为空。 */
      dayRate: ratio(sum.dayGain, sum.value.minus(sum.dayFlow).minus(sum.dayGain)),
      gain: sum.gain,
    };
  };
  return {
    period,
    through,
    market,
    accountName,
    lots,
    cleared,
    /** 不属于任何资产的差额。 */
    unassigned: figures.filter((row) => row.instrumentId === null),
    total: describe(figures),
    /** 几处加起来的金额、占比和收益。 */
    describe,
  };
}

/** 一种资产在几个账户里的金额加起来。有一处没有价格时为空。 */
const sumOf = (legs: readonly Leg[]) =>
  legs.length === 0 || legs.some(({ value }) => value === null)
    ? null
    : Decimal.sum(...legs.map(({ value }) => value!));

/** 一种资产在几个账户里的数量加起来。有一处只填了金额时没有合计。 */
export function totalQuantity(legs: readonly Leg[]) {
  if (legs.length === 0 || legs.some(({ quantity }) => quantity === null)) return null;
  return Decimal.sum(...legs.map(({ quantity }) => quantity!));
}

/**
 * 按平台给出的成本算的盈亏。有一处不知道成本时为空，因为只算一部分会让人误解。
 * 金额按今天的汇率换算，所以不含持有期间的汇率变化。
 */
export function unrealizedOf(
  legs: readonly Leg[],
  convert: (amount: Decimal, currency: string) => Decimal | undefined,
) {
  const quantity = totalQuantity(legs);
  const price = legs[0]?.price;
  if (!quantity || quantity.isZero() || !price || legs.some(({ cost }) => cost === null)) {
    return null;
  }
  const cost = Decimal.sum(...legs.map((leg) => leg.cost!));
  const profit = quantity.times(price.value).minus(cost);
  const gain = convert(profit, price.currency);
  if (!gain) return null;
  return {
    gain,
    /** 相对成本的比例。摊薄成本可能不是正数，这时没有意义。空头的数量和成本都是负数。 */
    rate: cost.div(quantity).gt(0) ? ratio(profit, cost) : null,
    /** 每一份的成本，是公开价格的货币。和单价一样不隐藏。 */
    unitCost: {
      value: cost.div(quantity).toSignificantDigits(8).toString(),
      currency: price.currency,
    },
  };
}

/** 当前持仓。不论怎么分组，合计都和总览一致。 */
export async function getHoldings(
  tx: Transaction,
  currency: DisplayCurrency,
  scope?: Scope,
  loaded?: Loaded,
) {
  const { period, through, market, accountName, lots, cleared, unassigned, total, describe } =
    await loadLots(tx, currency, scope, loaded);

  const convert = (amount: Decimal, code: string) =>
    market.convert({ amount, currency: code }, through, currency);
  const oneDollar = convert(new Decimal(1), "USD");
  /** 没有价格的不算。DeFi 仓位看每一种代币，因为存款和借款可能刚好抵消。 */
  const isDust = (legs: readonly Pick<Leg, "value">[]) =>
    oneDollar !== undefined &&
    legs.length > 0 &&
    legs.every(({ value }) => value?.abs().lt(oneDollar));

  /** 普通资产各占一行，同一个 DeFi 仓位里的代币和负债合成一行。 */
  const listAssets = (keyOfAsset: (lot: Lot) => string) =>
    [
      ...Map.groupBy(lots, (lot) =>
        lot.group ? `${lot.accountId}/${lot.group.key}` : keyOfAsset(lot),
      ),
    ]
      .map(([key, members]) => {
        const { accountId, instrument, group } = members[0]!;
        const legs = members.flatMap((lot) => lot.legs);
        const names = new Set(members.map((lot) => accountName.get(lot.accountId)!));
        return {
          key,
          /** 详情页的地址。DeFi 仓位没有详情页。 */
          instrumentId: group ? null : instrument.id,
          ...describe(members),
          name: group?.name ?? instrument.name,
          // 自定义资产没有代码，交易所的币种名称就是代码，都不用重复显示。
          symbol: group || instrument.symbol === instrument.name ? null : instrument.symbol,
          category: categoryOf(instrument, group !== null),
          account: String(accountId),
          accountName: [...names].join("、"),
          note: group ? null : (members.find((lot) => lot.note)?.note ?? null),
          /** 不到 1 美元。 */
          isDust: isDust(group ? legs : [{ value: sumOf(legs) }]),
          /** DeFi 仓位由几种代币组成，写在 legs 里。 */
          quantity: group ? null : totalQuantity(legs),
          price: group ? null : (legs.find((leg) => leg.price)?.price ?? null),
          unrealized: group ? null : unrealizedOf(legs, convert),
          /** DeFi 仓位里的代币，按金额从高到低。普通资产为空。 */
          legs: group
            ? legs
                .toSorted((a, b) => (b.value ?? ZERO).cmp(a.value ?? ZERO))
                .map(({ cost: _cost, ...leg }) => leg)
            : [],
        };
      })
      .toSorted((a, b) => b.value.cmp(a.value));
  const assets = listAssets(({ accountId, instrument }) => `${accountId}:${instrument.id}`);
  /** 几个账户都有的同一资产合并成一行。 */
  const merged = listAssets(({ instrument }) => String(instrument.id));
  const dustOf = (rows: typeof assets) => {
    const small = rows.filter((asset) => asset.isDust);
    return { count: small.length, value: Decimal.sum(0, ...small.map(({ value }) => value)) };
  };

  const names = {
    account: accountName,
    asset: new Map(lots.map(({ instrument }) => [instrument.id, instrument])),
  };
  const groupBy = (dimension: Dimension) => {
    const keyOfLot = ({ accountId, instrument, group }: Lot) =>
      groupKeys[dimension]({ accountId, instrument, inDefi: group !== null });
    const found = [...Map.groupBy(lots, keyOfLot)].map(([key, items]) => ({
      key,
      items,
      ...describe(items),
    }));
    const sorted = found.toSorted((a, b) => b.value.cmp(a.value));
    const rest = dimension === "asset" ? sorted.splice(TOP_ASSETS) : [];
    if (rest.length > 0) {
      const items = rest.flatMap((group) => group.items);
      sorted.push({ key: OTHER, items, ...describe(items) });
    }
    return sorted.map(({ items: _items, ...group }) => ({
      ...group,
      label: groupLabel(dimension, group.key, names),
    }));
  };

  /** 今天涨跌金额最大的几项。几个账户都有的同一资产合并成一项。 */
  const movers = [
    ...Map.groupBy([...lots, ...cleared], ({ accountId, instrument, group }) =>
      group ? `${accountId}/${group.key}` : instrument.id,
    ).values(),
  ]
    .map((members) => {
      const { group, instrument } = members[0]!;
      const { dayGain, dayRate } = describe(members);
      return { name: group?.name ?? instrument.name, dayGain, dayRate };
    })
    .filter((mover) => !mover.dayGain.isZero())
    .toSorted((a, b) => b.dayGain.abs().cmp(a.dayGain.abs()))
    .slice(0, 7);

  const gainsOf = (items: readonly Figures[]) => {
    const { dayGain, gain } = addUp(items);
    return { dayGain, gain };
  };
  const incomes = period
    ? await loadIncomes(tx, currency, { after: period.first, through }, scope)
    : [];
  const splitDay = splitUnassigned(
    addUp(unassigned).dayGain,
    incomes.filter(({ date }) => date === through),
  );
  const clearedNames = cleared
    .filter((lot) => !lot.gain.isZero())
    .toSorted((a, b) => b.gain.abs().cmp(a.gain.abs()))
    .map((lot) => lot.group?.name ?? lot.instrument.name);
  return {
    /** 累计收益的起算日。 */
    since: period?.first ?? null,
    through,
    total,
    assets,
    merged,
    dust: { assets: dustOf(assets), merged: dustOf(merged) },
    groups: {
      category: groupBy("category"),
      account: groupBy("account"),
      currency: groupBy("currency"),
      asset: groupBy("asset"),
    },
    /** 不属于任何现有持仓的收益，加上各分组才等于总收益。 */
    leftover: {
      total: gainsOf([...cleared, ...unassigned]),
      cleared: { ...gainsOf(cleared), names: [...new Set(clearedNames)] },
      /** 分红、利息、手续费和买卖价差等。 */
      unassigned: splitUnassigned(addUp(unassigned).gain, incomes).map((part, index) => ({
        ...part,
        dayGain: splitDay[index]!.gain,
      })),
    },
    movers,
  };
}

/** 隐藏金额时不给出数量，因为乘上公开的价格就是金额。 */
export function withoutQuantities(holdings: Awaited<ReturnType<typeof getHoldings>>) {
  const strip = <T extends { quantity: Decimal | null }>(item: T) => ({ ...item, quantity: null });
  const stripAll = (assets: typeof holdings.assets) =>
    assets.map((asset) => ({ ...strip(asset), legs: asset.legs.map(strip) }));
  return {
    ...holdings,
    assets: stripAll(holdings.assets),
    merged: stripAll(holdings.merged),
  };
}
