import { and, desc, eq, gte, inArray, isNotNull, lt, lte, ne, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays, eachDay, startOfDay, toDay } from "../calendar";
import type { Database } from "../db/client";
import {
  accounts,
  cashFlows,
  dailyValues,
  instruments,
  positions,
  prices,
  snapshots,
} from "../db/schema";
import { Decimal } from "../decimal";
import type { PositionProvider } from "../providers/types";
import {
  calculateDays,
  DISPLAY_CURRENCIES,
  mapAmounts,
  type Amounts,
  type DayState,
  type DerivedFlow,
} from "./calculate";
import { MarketData, type Holding } from "./market-data";

export interface RecomputeDeps {
  /** 传入事务时，重算和这个事务里的其他修改一起生效。 */
  db: Database | Transaction;
  findProvider: (id: string) => PositionProvider;
}

export interface DayRange {
  from: string;
  /** 不填表示到今天。 */
  to?: string;
}

/** 每条 daily_values 有 7 个参数，Postgres 一条语句最多 65535 个。 */
const BATCH = 5_000;

/** 同一账户的修改和重算排队执行，后开始的能读到先完成的结果。 */
export async function lockAccount(tx: Transaction, accountId: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('recompute'), ${accountId}::int)`);
}

/** 重算一个账户在一段日期内的每日数据，其他日期不动。 */
export async function recomputeAccount(deps: RecomputeDeps, accountId: number, range: DayRange) {
  await deps.db.transaction(async (tx) => {
    await lockAccount(tx, accountId);
    const [account] = await tx.select().from(accounts).where(eq(accounts.id, accountId));
    if (!account) return;

    const now = new Date();
    const today = toDay(now);
    const to = range.to && range.to < today ? range.to : today;
    // 算到今天时，顺便补上之前中断或还没结算的日子，否则下面更新 computedThrough 后它们会被漏掉。
    const settled = account.computedThrough ?? "0001-01-01";
    const since = to === today && settled < range.from ? settled : range.from;
    const [first] = await tx
      .select({ takenAt: sql<Date | null>`min(${snapshots.takenAt})`.mapWith(snapshots.takenAt) })
      .from(snapshots)
      .where(eq(snapshots.accountId, accountId));
    const firstDay = first?.takenAt ? toDay(first.takenAt) : undefined;
    const from = firstDay && firstDay > since ? firstDay : since;

    await tx
      .delete(dailyValues)
      .where(
        and(
          eq(dailyValues.accountId, accountId),
          gte(dailyValues.date, since),
          lte(dailyValues.date, to),
        ),
      );
    const days = firstDay ? eachDay(from, to) : [];
    const { opening, states } = await loadStates(tx, accountId, from, to);
    const hasRecords = deps.findProvider(account.providerId).fetchCashFlows !== undefined;
    const recorded = hasRecords ? await loadRecords(tx, accountId) : [];
    const ids = new Set(recorded.map((flow) => flow.instrumentId));
    for (const state of [opening, ...states.values()]) {
      for (const instrumentId of state?.holdings.keys() ?? []) ids.add(instrumentId);
    }
    const market = await MarketData.load(tx, [...ids], addDays(from, -1), today);
    const overrides = await tx
      .select({ day: cashFlows.date, category: cashFlows.category })
      .from(cashFlows)
      .where(and(eq(cashFlows.accountId, accountId), eq(cashFlows.source, "inferred")));

    const { rows, derived } = calculateDays<Holding>({
      days,
      opening,
      states,
      value: (holding, state, day) => market.value(holding, state.takenAt, day),
      platformFlows: hasRecords ? assignToDays(recorded, opening, states, market) : undefined,
      categories: new Map(overrides.map((row) => [row.day, row.category])),
    });

    const values = rows.flatMap(({ day, instrumentId, ...amounts }) =>
      DISPLAY_CURRENCIES.map((currency) => ({
        accountId,
        instrumentId,
        date: day,
        currency,
        value: amounts.value[currency].toString(),
        netFlow: amounts.netFlow[currency].toString(),
        gain: amounts.gain[currency].toString(),
      })),
    );
    for (let start = 0; start < values.length; start += BATCH) {
      await tx.insert(dailyValues).values(values.slice(start, start + BATCH));
    }
    await saveDerivedFlows(tx, accountId, since, to, derived);
    if (to === today) {
      await tx.update(accounts).set({ computedThrough: today }).where(eq(accounts.id, accountId));
    }
  });
}

/** 每天最后一份快照，以及第一天之前的状态。 */
async function loadStates(tx: Transaction, accountId: number, from: string, to: string) {
  const localDay = sql<string>`to_char(${snapshots.takenAt} at time zone 'Asia/Shanghai', 'YYYY-MM-DD')`;
  const newestFirst = [desc(snapshots.takenAt), desc(snapshots.id)];
  const owned = eq(snapshots.accountId, accountId);
  const [earlier] = await tx
    .select({ id: snapshots.id, takenAt: snapshots.takenAt })
    .from(snapshots)
    .where(and(owned, lt(snapshots.takenAt, startOfDay(from))))
    .orderBy(...newestFirst)
    .limit(1);
  const daily = await tx
    .selectDistinctOn([localDay], { day: localDay, id: snapshots.id, takenAt: snapshots.takenAt })
    .from(snapshots)
    .where(
      and(
        owned,
        gte(snapshots.takenAt, startOfDay(from)),
        lt(snapshots.takenAt, startOfDay(addDays(to, 1))),
      ),
    )
    .orderBy(localDay, ...newestFirst);
  const heads = earlier ? [earlier, ...daily] : daily;
  const stateOf = new Map<number, DayState<Holding>>(
    heads.map(({ id, takenAt }) => [id, { takenAt, holdings: new Map() }]),
  );
  if (heads.length > 0) {
    const items = await tx
      .select()
      .from(positions)
      .where(inArray(positions.snapshotId, [...stateOf.keys()]));
    for (const { snapshotId, instrumentId, quantity, amount, amountCurrency } of items) {
      const { holdings } = stateOf.get(snapshotId)!;
      const list = holdings.get(instrumentId) ?? [];
      list.push({
        instrumentId,
        quantity: quantity === null ? null : new Decimal(quantity),
        amount: amount === null ? null : new Decimal(amount),
        amountCurrency,
      });
      holdings.set(instrumentId, list);
    }
  }
  return {
    opening: earlier && stateOf.get(earlier.id),
    states: new Map(daily.map(({ day, id }) => [day, stateOf.get(id)!])),
  };
}

function loadRecords(tx: Transaction, accountId: number) {
  return tx
    .select({
      instrumentId: cashFlows.instrumentId,
      amount: cashFlows.amount,
      occurredAt: cashFlows.occurredAt,
    })
    .from(cashFlows)
    .where(
      and(
        eq(cashFlows.accountId, accountId),
        eq(cashFlows.source, "platform"),
        isNotNull(cashFlows.occurredAt),
      ),
    );
}

/**
 * 平台记录算在第一份包含它的快照那天。
 * 零点前到账、零点后才同步的钱，如果按到账日期算，会先出现一天假亏损，再出现一天假盈利。
 */
function assignToDays(
  records: Awaited<ReturnType<typeof loadRecords>>,
  opening: DayState<Holding> | undefined,
  states: Map<string, DayState<Holding>>,
  market: MarketData,
) {
  const flows = new Map<string, Amounts>();
  const ordered = [...states].toSorted(([a], [b]) => (a < b ? -1 : 1));
  for (const { instrumentId, amount, occurredAt } of records) {
    // 更早的快照已经包含这笔钱，算在前面的日子里。
    if (opening && occurredAt! <= opening.takenAt) continue;
    const day = ordered.find(([, state]) => state.takenAt >= occurredAt!)?.[0];
    if (!day) continue;
    const holding = {
      instrumentId,
      quantity: new Decimal(amount),
      amount: null,
      amountCurrency: null,
    };
    const value = market.value(holding, occurredAt!, day);
    if (!value) continue;
    const existing = flows.get(day);
    flows.set(day, existing ? mapAmounts((c) => existing[c].plus(value[c])) : value);
  }
  return flows;
}

/** 推算出的出入金以美元保存。用户改过归类的保留归类，只更新金额。 */
async function saveDerivedFlows(
  tx: Transaction,
  accountId: number,
  from: string,
  to: string,
  derived: DerivedFlow[],
) {
  const scope = and(
    eq(cashFlows.accountId, accountId),
    ne(cashFlows.source, "platform"),
    gte(cashFlows.date, from),
    lte(cashFlows.date, to),
  );
  await tx.delete(cashFlows).where(and(scope, eq(cashFlows.category, "transfer")));
  await tx.update(cashFlows).set({ amount: "0" }).where(scope);
  if (derived.length === 0) return;
  const [usd] = await tx
    .insert(instruments)
    .values({ kind: "cash", symbol: "USD", name: "美元现金", currency: "USD" })
    .onConflictDoUpdate({
      target: [
        instruments.kind,
        instruments.market,
        instruments.symbol,
        instruments.contractAddress,
      ],
      set: { name: sql`${instruments.name}` },
    })
    .returning({ id: instruments.id });
  await tx
    .insert(cashFlows)
    .values(
      derived.map(({ day, source, amount }) => ({
        accountId,
        date: day,
        source,
        amount: amount.USD.toString(),
        instrumentId: usd!.id,
      })),
    )
    .onConflictDoUpdate({
      target: [cashFlows.accountId, cashFlows.date],
      targetWhere: sql`${cashFlows.source} <> 'platform'`,
      set: { amount: sql`excluded.amount` },
    });
}

/** 价格变化后，重算持有过或转入转出过这个资产的账户。 */
export async function recomputeForPrices(deps: RecomputeDeps, changes: Map<number, DayRange>) {
  const { db } = deps;
  const byAccount = new Map<number, DayRange>();
  for (const [instrumentId, { from, to }] of changes) {
    // 在这之前没有价格时，更早的日子用的也是这条价格。
    const [earlier] = await db
      .select({ date: prices.date })
      .from(prices)
      .where(
        and(
          eq(prices.instrumentId, instrumentId),
          eq(prices.isLatest, false),
          sql`${prices.date} < ${from}`,
        ),
      )
      .limit(1);
    // 变化一直影响到下一条收盘价那天，因为那天的收益要减去前一天的金额。
    const [next] = to
      ? await db
          .select({ date: prices.date })
          .from(prices)
          .where(
            and(
              eq(prices.instrumentId, instrumentId),
              eq(prices.isLatest, false),
              sql`${prices.date} > ${to}`,
            ),
          )
          .orderBy(prices.date)
          .limit(1)
      : [];
    const holders = await db
      .selectDistinct({ accountId: snapshots.accountId })
      .from(positions)
      .innerJoin(snapshots, eq(snapshots.id, positions.snapshotId))
      .where(eq(positions.instrumentId, instrumentId))
      .union(
        db
          .select({ accountId: cashFlows.accountId })
          .from(cashFlows)
          .where(eq(cashFlows.instrumentId, instrumentId)),
      );
    const range = { from: earlier ? from : "0001-01-01", to: next?.date };
    for (const { accountId } of holders) {
      byAccount.set(accountId, mergeRanges(byAccount.get(accountId), range));
    }
  }
  for (const [accountId, range] of byAccount) await recomputeAccount(deps, accountId, range);
}

function mergeRanges(a: DayRange | undefined, b: DayRange): DayRange {
  if (!a) return b;
  const to = a.to && b.to ? (a.to > b.to ? a.to : b.to) : undefined;
  return { from: a.from < b.from ? a.from : b.from, to };
}

/** 汇率变化影响所有账户。 */
export async function recomputeAll(deps: RecomputeDeps, range: DayRange) {
  const rows = await deps.db.select({ id: accounts.id }).from(accounts).orderBy(accounts.id);
  for (const { id } of rows) await recomputeAccount(deps, id, range);
}

/**
 * 补算还没有算到今天的账户，包括有新快照的，以及过了零点的。
 * 最后算过的那天用的可能是盘中价，所以从那天开始。
 */
export async function recomputeStale(deps: RecomputeDeps) {
  const rows = await deps.db
    .select({ id: accounts.id, computedThrough: accounts.computedThrough })
    .from(accounts)
    .where(lt(accounts.computedThrough, toDay(new Date())));
  for (const { id, computedThrough } of rows) {
    try {
      await recomputeAccount(deps, id, { from: computedThrough! });
    } catch (error) {
      console.error(`账户 ${id} 的每日数据计算失败，稍后重试`, error);
    }
  }
}
