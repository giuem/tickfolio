import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays, eachDay, startOfDay, toDay } from "../calendar";
import { dailyValues, instruments, positions, prices, snapshots } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import { categoryOf } from "./category";
import { loadLots, totalQuantity, unrealizedOf } from "./holdings";
import { loadIncomes } from "./incomes";
import type { MarketData } from "./market-data";
import { baselineOf, type Range } from "./ranges";
import { inScope, type Scope } from "./scope";

/** 不到 1 美元的变化多半是利息和手续费，每天都有，不列出来。 */
const NEGLIGIBLE = 1;

/** 某个账户某天最后一份快照里持有多少。 */
interface DayQuantity {
  accountId: number;
  day: string;
  takenAt: Date;
  quantity: Decimal;
}

/** 每个账户每天结束时持有多少，包括在 DeFi 仓位里的。没有持有的日子是 0，没有更新的日子没有。 */
async function loadQuantities(tx: Transaction, instrumentId: number, scope: Scope) {
  const day = sql<string>`to_char(${snapshots.takenAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`;
  const daily = tx
    .selectDistinctOn([snapshots.accountId, day], {
      id: snapshots.id,
      accountId: snapshots.accountId,
      takenAt: snapshots.takenAt,
      day: day.as("day"),
    })
    .from(snapshots)
    .where(inScope(snapshots.accountId, scope))
    .orderBy(snapshots.accountId, day, sql`${snapshots.takenAt} desc`, sql`${snapshots.id} desc`)
    .as("daily");
  const rows = await tx
    .select({
      accountId: daily.accountId,
      day: daily.day,
      takenAt: daily.takenAt,
      quantity: sql`coalesce(sum(${positions.quantity}), 0)`.mapWith(
        (value: string) => new Decimal(value),
      ),
    })
    .from(daily)
    .leftJoin(
      positions,
      and(eq(positions.snapshotId, daily.id), eq(positions.instrumentId, instrumentId)),
    )
    .groupBy(daily.accountId, daily.day, daily.takenAt)
    .orderBy(asc(daily.day), asc(daily.accountId));
  return rows satisfies DayQuantity[];
}

/** 一天里持有数量的变化，几个账户合在一起，所以在自己的账户之间转移不算。 */
interface QuantityChange {
  date: string;
  isIncrease: boolean;
  /** 增加为正。隐藏金额时为空。 */
  change: Decimal | null;
  /** 变化后一共持有多少。隐藏金额时为空。 */
  quantity: Decimal | null;
  /** 有账户在这天接入，增加的是本来就有的。 */
  isInitial: boolean;
}

function listChanges(rows: readonly DayQuantity[], instrumentId: number, market: MarketData) {
  const latest = new Map<number, DayQuantity>();
  const changes: QuantityChange[] = [];
  for (const [date, members] of Map.groupBy(rows, (row) => row.day)) {
    const end = startOfDay(addDays(date, 1));
    let change = new Decimal(0);
    let isInitial = false;
    for (const row of members) {
      const before = latest.get(row.accountId);
      // 拆股后股数会变，但不是买卖，所以把之前的数量换算过来再比。
      const held = before
        ? market.quantityAt(instrumentId, before.quantity, before.takenAt, row.takenAt)
        : new Decimal(0);
      change = change.plus(row.quantity).minus(held);
      if (!before && !row.quantity.isZero()) isInitial = true;
      latest.set(row.accountId, row);
    }
    const holding = { instrumentId, quantity: change, amount: null, amountCurrency: null };
    const worth = market.value(holding, end, date, "USD");
    if (change.isZero() || worth?.abs().lt(NEGLIGIBLE)) continue;
    const quantity = Decimal.sum(
      ...[...latest.values()].map((row) =>
        market.quantityAt(instrumentId, row.quantity, row.takenAt, end),
      ),
    );
    changes.push({ date, isIncrease: change.isPositive(), change, quantity, isInitial });
  }
  return changes;
}

/** 每天的收盘价，拆股前的换算成现在的股数，否则拆股那天会像是大跌。最后一天用最新价。 */
async function loadPrices(
  tx: Transaction,
  instrumentId: number,
  { from, through }: { from: string; through: string },
  market: MarketData,
) {
  const now = startOfDay(addDays(through, 1));
  const one = new Decimal(1);
  const adjust = (price: Decimal, asOf: Date) =>
    price.div(market.quantityAt(instrumentId, one, asOf, now));
  const closes = await tx
    .select({ date: prices.date, price: prices.price, asOf: prices.asOf })
    .from(prices)
    .where(
      and(
        eq(prices.instrumentId, instrumentId),
        eq(prices.isLatest, false),
        gte(prices.date, from),
        lt(prices.date, addDays(through, 1)),
      ),
    )
    .orderBy(asc(prices.date));
  const points = closes.map(({ date, price, asOf }) => ({
    date,
    price: adjust(new Decimal(price), asOf).toDecimalPlaces(8).toString(),
  }));
  const latest = market.quote(instrumentId, through);
  if (!latest) return points;
  const date = toDay(latest.asOf);
  const price = adjust(latest.price, latest.asOf).toDecimalPlaces(8).toString();
  if (date < from) return points;
  return [...points.filter((point) => point.date < date), { date, price }];
}

/** 一个资产在各个账户里的持仓、价格走势、金额走势和数量变化。从来没有持有过时返回 undefined。 */
export async function getInstrument(
  tx: Transaction,
  currency: DisplayCurrency,
  { id, range }: { id: number; range: Range },
  scope?: Scope,
) {
  const [instrument] = await tx.select().from(instruments).where(eq(instruments.id, id));
  if (!instrument || instrument.kind === "index") return undefined;
  const { period, through, lots, cleared, describe, market, accountName } = await loadLots(
    tx,
    currency,
    scope,
  );
  const mine = lots.filter((lot) => lot.instrument.id === id);
  const past = cleared.filter((lot) => lot.instrument.id === id);
  if (mine.length + past.length === 0) return undefined;

  const baseline = baselineOf(range, through);
  const start = period?.first ?? through;
  const from = baseline && baseline > start ? baseline : start;
  const values = await tx
    .select({
      date: dailyValues.date,
      value: sql`sum(${dailyValues.value})`.mapWith((value: string) => new Decimal(value)),
    })
    .from(dailyValues)
    .where(
      and(
        eq(dailyValues.instrumentId, id),
        eq(dailyValues.currency, currency),
        gte(dailyValues.date, from),
        lt(dailyValues.date, addDays(through, 1)),
        inScope(dailyValues.accountId, scope),
      ),
    )
    .groupBy(dailyValues.date)
    .orderBy(asc(dailyValues.date));
  const dividends = (await loadIncomes(tx, currency, { after: start, through }, scope)).filter(
    (income) => income.kind === "dividend" && income.instrument?.id === id,
  );
  const valueOf = new Map(values.map(({ date, value }) => [date, value]));
  const legs = mine.flatMap((lot) => lot.legs);
  const row = (lot: (typeof lots)[number]) => ({
    key: `${lot.accountId}/${lot.group?.key ?? ""}`,
    accountName: accountName.get(lot.accountId)!,
    /** 在哪个 DeFi 仓位里，直接持有时为空。 */
    group: lot.group?.name ?? null,
    quantity: totalQuantity(lot.legs),
    ...describe([lot]),
  });
  return {
    id,
    name: instrument.name,
    symbol: instrument.symbol === instrument.name ? null : instrument.symbol,
    category: categoryOf(instrument, false),
    /** 累计收益的起算日。 */
    since: start,
    ...describe([...mine, ...past]),
    quantity: totalQuantity(legs),
    price: legs.find((leg) => leg.price)?.price ?? null,
    unrealized: unrealizedOf(legs, (amount, code) =>
      market.convert({ amount, currency: code }, through, currency),
    ),
    /** 收到的分红，没有扣税。平台没有记录时是 0。 */
    dividends: Decimal.sum(0, ...dividends.map(({ amount }) => amount)),
    places: mine.map(row).toSorted((a, b) => b.value.cmp(a.value)),
    /** 现金没有价格。 */
    prices: instrument.kind === "cash" ? [] : await loadPrices(tx, id, { from, through }, market),
    priceCurrency: market.quote(id, through)?.currency ?? instrument.currency,
    /** 每天的金额，没有持有的日子是 0。 */
    values: eachDay(from, through).map((date) => ({
      date,
      value: valueOf.get(date) ?? new Decimal(0),
    })),
    /** 新的在前。 */
    changes: listChanges(await loadQuantities(tx, id, scope), id, market).toReversed(),
  };
}

export type InstrumentDetail = NonNullable<Awaited<ReturnType<typeof getInstrument>>>;

/** 隐藏金额时不给出数量，因为乘上公开的价格就是金额。变化的方向和日期照常给出。 */
export function withoutInstrumentQuantities(detail: InstrumentDetail): InstrumentDetail {
  return {
    ...detail,
    quantity: null,
    places: detail.places.map((place) => ({ ...place, quantity: null })),
    changes: detail.changes.map((item) => ({ ...item, change: null, quantity: null })),
  };
}
