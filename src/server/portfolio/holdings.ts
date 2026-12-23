import { and, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays, startOfDay, toDay } from "../calendar";
import { accounts, dailyValues, instruments, positions, snapshots } from "../db/schema";
import { Decimal } from "../decimal";
import { expectedPriceDay } from "../prices/sessions";
import type { DisplayCurrency } from "./calculate";
import { categoryOf } from "./category";
import { MarketData } from "./market-data";
import { getPeriod } from "./performance";

/** 昨天的金额 + dayFlow + dayGain = value。 */
interface Figures {
  value: Decimal;
  dayFlow: Decimal;
  dayGain: Decimal;
  /** 累计收益。 */
  gain: Decimal;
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

/** 按权重分摊，尾差归最后一份，所以加起来总是等于原来的数。 */
function allocate(amount: Decimal, weights: Decimal[]) {
  const whole = Decimal.sum(...weights);
  let rest = amount;
  return weights.map((weight, index) => {
    if (index === weights.length - 1) return rest;
    const part = whole.isZero() ? ZERO : amount.times(weight).div(whole).toDecimalPlaces(8);
    rest = rest.minus(part);
    return part;
  });
}

/**
 * 每日数据里同一资产只有一个合计，而它可能分布在钱包和几个 DeFi 仓位里。
 * 金额逐处估值，流入和收益按金额分摊。
 */
function split(figures: Figures, worths: Decimal[]): Figures[] {
  const weights = worths.map((worth) => worth.abs());
  const dayFlow = allocate(figures.dayFlow, weights);
  const dayGain = allocate(figures.dayGain, weights);
  const gain = allocate(figures.gain, weights);
  let rest = figures.value;
  return worths.map((worth, index) => {
    const value = index === worths.length - 1 ? rest : worth;
    rest = rest.minus(value);
    return { value, dayFlow: dayFlow[index]!, dayGain: dayGain[index]!, gain: gain[index]! };
  });
}

const decimal = (value: string) => new Decimal(value);

/**
 * 每个账户的每个资产：through 当天的金额和收益，以及累计收益。
 * 第一天的金额是期初，所以那天的收益不计入，和 getPerformance 一致。
 */
async function loadFigures(
  tx: Transaction,
  currency: DisplayCurrency,
  { first, through }: { first: string; through: string },
) {
  const { accountId, instrumentId, date, value, netFlow, gain } = dailyValues;
  const isLast = sql`${date} = ${through}`;
  const afterFirst = sql`${date} > ${first}`;
  return tx
    .select({
      accountId,
      instrumentId,
      value: sql`coalesce(sum(${value}) filter (where ${isLast}), 0)`.mapWith(decimal),
      dayFlow: sql`coalesce(sum(${netFlow}) filter (where ${isLast}), 0)`.mapWith(decimal),
      dayGain: sql`coalesce(sum(${gain}) filter (where ${isLast} and ${afterFirst}), 0)`.mapWith(
        decimal,
      ),
      gain: sql`coalesce(sum(${gain}) filter (where ${afterFirst}), 0)`.mapWith(decimal),
    })
    .from(dailyValues)
    .where(and(eq(dailyValues.currency, currency), lte(date, through)))
    .groupBy(accountId, instrumentId);
}

/** 每个账户在某天结束时的持仓。 */
function loadPositions(tx: Transaction, day: string) {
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
      groupKey: positions.groupKey,
      groupName: positions.groupName,
    })
    .from(accounts)
    .innerJoinLateral(newest, sql`true`)
    .innerJoin(positions, eq(positions.snapshotId, newest.id))
    .orderBy(positions.id);
}

type Position = Awaited<ReturnType<typeof loadPositions>>[number];

/** 需要向用户说明的估值方式。 */
export type PriceNote =
  | { kind: "missing" }
  | { kind: "amount_only" }
  | { kind: "old"; day: string };

/** 某个账户在某一处持有的某个资产。 */
interface Lot extends Figures {
  accountId: number;
  instrument: typeof instruments.$inferSelect;
  group: { key: string; name: string } | null;
  note: PriceNote | null;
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

/** 当前持仓。金额和收益都来自每日数据，所以不论怎么分组，合计都和总览一致。 */
export async function getHoldings(tx: Transaction, currency: DisplayCurrency) {
  const today = toDay(new Date());
  const period = await getPeriod(tx);
  const through = period?.through ?? today;
  const figures = period ? await loadFigures(tx, currency, period) : [];
  const held = await loadPositions(tx, through);
  const names = await tx.select({ id: accounts.id, name: accounts.name }).from(accounts);
  const accountName = new Map(names.map(({ id, name }) => [id, name]));
  const ids = [...new Set([...figures, ...held].flatMap((row) => row.instrumentId ?? []))];
  const instrumentRows = await tx.select().from(instruments).where(inArray(instruments.id, ids));
  const instrumentOf = new Map(instrumentRows.map((row) => [row.id, row]));
  const market = await MarketData.load(tx, ids, through, today);

  const keyOf = (row: { accountId: number; instrumentId: number | null }) =>
    `${row.accountId}:${row.instrumentId}`;
  const positionsOf = Map.groupBy(held, keyOf);
  const figuresOf = new Map(figures.map((row) => [keyOf(row), row]));

  const lots: Lot[] = [];
  /** 金额已经为零，只留下收益的资产。 */
  const cleared: Lot[] = [];
  for (const row of figures) {
    if (row.instrumentId === null || positionsOf.has(keyOf(row))) continue;
    const instrument = instrumentOf.get(row.instrumentId)!;
    const lot = { ...row, instrument, group: null, note: null };
    // 刚写入新快照、还没有重算完时，已经卖掉的资产还有金额，先当作持有。
    (row.value.isZero() ? cleared : lots).push(lot);
  }
  for (const [key, places] of positionsOf) {
    const { accountId, instrumentId } = places[0]!;
    const instrument = instrumentOf.get(instrumentId)!;
    const worths = places.map((place) => {
      const holding = {
        instrumentId,
        quantity: place.quantity === null ? null : new Decimal(place.quantity),
        amount: place.amount === null ? null : new Decimal(place.amount),
        amountCurrency: place.amountCurrency,
      };
      return market.value(holding, place.takenAt, through)?.[currency];
    });
    const shares = split(
      figuresOf.get(key) ?? addUp([]),
      worths.map((worth) => worth ?? ZERO),
    );
    for (const [index, place] of places.entries()) {
      const { groupKey, groupName } = place;
      lots.push({
        ...shares[index]!,
        accountId,
        instrument,
        group: groupKey === null ? null : { key: groupKey, name: groupName ?? groupKey },
        note: worths[index]
          ? describePrice(place, instrument, market, through, today)
          : { kind: "missing" },
      });
    }
  }

  const total = addUp([...figures]);
  const describe = (sum: Figures) => ({
    value: sum.value,
    share: ratio(sum.value, total.value) ?? "0",
    dayGain: sum.dayGain,
    /** 今日涨跌幅。昨天没有持有时为空。 */
    dayRate: ratio(sum.dayGain, sum.value.minus(sum.dayFlow).minus(sum.dayGain)),
    gain: sum.gain,
  });

  /** 普通资产各占一行，同一个 DeFi 仓位里的代币和负债合成一行。 */
  const assets = [
    ...Map.groupBy(lots, ({ accountId, instrument, group }) =>
      group ? `${accountId}/${group.key}` : `${accountId}:${instrument.id}`,
    ),
  ]
    .map(([key, members]) => {
      const { accountId, instrument, group, note } = members[0]!;
      return {
        key,
        ...describe(addUp(members)),
        name: group?.name ?? instrument.name,
        // 自定义资产没有代码，交易所的币种名称就是代码，都不用重复显示。
        symbol: group || instrument.symbol === instrument.name ? null : instrument.symbol,
        category: categoryOf(instrument, group !== null),
        account: String(accountId),
        accountName: accountName.get(accountId)!,
        note: group ? null : note,
        /** DeFi 仓位里的代币，负债为负。普通资产为空。 */
        legs: group
          ? members
              .toSorted((a, b) => b.value.cmp(a.value))
              .map((lot) => ({
                symbol: lot.instrument.symbol,
                value: lot.note?.kind === "missing" ? null : lot.value,
              }))
          : [],
      };
    })
    .toSorted((a, b) => b.value.cmp(a.value));

  const groupBy = (field: "category" | "account") => {
    const members = Map.groupBy(lots, ({ accountId, instrument, group }) =>
      field === "account" ? String(accountId) : categoryOf(instrument, group !== null),
    );
    return [...members]
      .map(([key, items]) => ({
        key,
        label: field === "account" ? accountName.get(Number(key))! : key,
        ...describe(addUp(items)),
      }))
      .toSorted((a, b) => b.value.cmp(a.value));
  };

  /** 今天涨跌金额最大的几项。几个账户都有的同一资产合并成一项。 */
  const movers = [
    ...Map.groupBy([...lots, ...cleared], ({ accountId, instrument, group }) =>
      group ? `${accountId}/${group.key}` : instrument.id,
    ).values(),
  ]
    .map((members) => {
      const { group, instrument } = members[0]!;
      const { dayGain, dayRate } = describe(addUp(members));
      return { name: group?.name ?? instrument.name, dayGain, dayRate };
    })
    .filter((mover) => !mover.dayGain.isZero())
    .toSorted((a, b) => b.dayGain.abs().cmp(a.dayGain.abs()))
    .slice(0, 7);

  const gainsOf = (items: readonly Figures[]) => {
    const { dayGain, gain } = addUp(items);
    return { dayGain, gain };
  };
  const unassigned = figures.filter((row) => row.instrumentId === null);
  const clearedNames = cleared
    .filter((lot) => !lot.gain.isZero())
    .toSorted((a, b) => b.gain.abs().cmp(a.gain.abs()))
    .map((lot) => lot.instrument.name);
  return {
    /** 累计收益的起算日。 */
    since: period?.first ?? null,
    through,
    total: describe(total),
    assets,
    groups: { category: groupBy("category"), account: groupBy("account") },
    /** 不属于任何现有持仓的收益，加上各分组才等于总收益。 */
    leftover: {
      total: gainsOf([...cleared, ...unassigned]),
      cleared: { ...gainsOf(cleared), names: [...new Set(clearedNames)] },
      /** 分红、利息和手续费等。 */
      unassigned: gainsOf(unassigned),
    },
    movers,
  };
}
