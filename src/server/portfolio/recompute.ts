import { and, desc, eq, gte, inArray, isNotNull, lt, lte, ne, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays, eachDay, startOfDay, toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, cashFlows, dailyValues, instruments, positions, snapshots } from "../db/schema";
import { Decimal } from "../decimal";
import type { RunResult } from "../jobs/runs";
import type { PositionProvider } from "../providers/types";
import {
  calculateDays,
  DISPLAY_CURRENCIES,
  mapAmounts,
  type Amounts,
  type DayState,
  type DerivedFlow,
  type FlowCategory,
  type Place,
} from "./calculate";
import { MarketData, type Holding } from "./market-data";
import { lockAccount } from "./stale";

export interface RecomputeDeps {
  /** 传入事务时，重算和这个事务里的其他修改一起生效。 */
  db: Database | Transaction;
  findProvider: (id: string) => PositionProvider;
}

type PlacedHolding = Holding & Place;

export interface DayRange {
  from: string;
  /** 不填表示到今天。 */
  to?: string;
}

/** 每条语句写多少行。几年的数据有二十多万行，分批是为了不占用太多内存。 */
const BATCH = 5_000;

type DailyValue = Omit<typeof dailyValues.$inferSelect, "id">;

/** 每一列用一个数组传给数据库。逐行绑定参数的话，光是拼语句就比写入还慢。 */
async function insertDailyValues(tx: Transaction, rows: DailyValue[]) {
  const column = (field: keyof DailyValue) => sql.param(rows.map((row) => row[field]));
  await tx.execute(sql`
    insert into daily_values
      (account_id, instrument_id, group_key, date, currency, value, net_flow, gain, existing)
    select * from unnest(
      ${column("accountId")}::bigint[],
      ${column("instrumentId")}::bigint[],
      ${column("groupKey")}::text[],
      ${column("date")}::date[],
      ${column("currency")}::display_currency[],
      ${column("value")}::numeric[],
      ${column("netFlow")}::numeric[],
      ${column("gain")}::numeric[],
      ${column("existing")}::numeric[]
    )
  `);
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
    const provider = deps.findProvider(account.providerId);
    const hasRecords = provider.fetchCashFlows !== undefined;
    // 不记录出入金时，原来算投入的都当作已有资产，保存的归类不变，重新打开后可以恢复。
    // 仍然要读平台记录，否则充值和提现会变成收益。
    const { recordCashFlows } = account;
    const effective = (category: FlowCategory): FlowCategory =>
      category === "transfer" && !recordCashFlows ? "existing" : category;
    const recorded = hasRecords ? await loadRecords(tx, accountId) : [];
    const ids = new Set(recorded.map((flow) => flow.instrumentId));
    const currencies = new Set<string | null>();
    for (const state of [opening, ...states.values()]) {
      for (const { instrumentId, amountCurrency } of state?.holdings ?? []) {
        ids.add(instrumentId);
        currencies.add(amountCurrency);
      }
    }
    const market = await MarketData.load(tx, [...ids], addDays(from, -1), today, currencies);
    const overrides = await tx
      .select({ day: cashFlows.date, category: cashFlows.category })
      .from(cashFlows)
      .where(
        and(
          eq(cashFlows.accountId, accountId),
          ne(cashFlows.source, "platform"),
          eq(cashFlows.corrected, true),
        ),
      );
    const recordedAs = (category: FlowCategory) =>
      assignToDays(
        recorded.filter((flow) => effective(flow.category) === category),
        opening,
        states,
        market,
      );

    const { rows, derived } = calculateDays<PlacedHolding>({
      days,
      opening,
      states,
      value: (holding, state, day) => market.values(holding, state.takenAt, day),
      platformFlows: hasRecords
        ? { transfer: recordedAs("transfer"), existing: recordedAs("existing") }
        : undefined,
      // 手动录入的是已经有的资产，投入由用户另外录。
      inferredAs: provider.auth.type === "none" ? "existing" : effective("transfer"),
      categories: new Map(overrides.map((row) => [row.day, effective(row.category)])),
    });

    const values = rows.flatMap(({ day, instrumentId, groupKey, ...amounts }) =>
      DISPLAY_CURRENCIES.map((currency) => ({
        accountId,
        instrumentId,
        groupKey,
        date: day,
        currency,
        value: amounts.value[currency].toString(),
        netFlow: amounts.netFlow[currency].toString(),
        gain: amounts.gain[currency].toString(),
        existing: amounts.existing[currency].toString(),
      })),
    );
    for (let start = 0; start < values.length; start += BATCH) {
      await insertDailyValues(tx, values.slice(start, start + BATCH));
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
  const stateOf = new Map<number, DayState<PlacedHolding>>(
    heads.map(({ id, takenAt }) => [id, { takenAt, holdings: [] }]),
  );
  if (heads.length > 0) {
    const items = await tx
      .select()
      .from(positions)
      .where(inArray(positions.snapshotId, [...stateOf.keys()]));
    for (const item of items) {
      const { snapshotId, instrumentId, groupKey, quantity, amount, amountCurrency } = item;
      stateOf.get(snapshotId)!.holdings.push({
        instrumentId,
        groupKey,
        quantity: quantity === null ? null : new Decimal(quantity),
        amount: amount === null ? null : new Decimal(amount),
        amountCurrency,
      });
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
      category: cashFlows.category,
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
  opening: DayState<PlacedHolding> | undefined,
  states: Map<string, DayState<PlacedHolding>>,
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
    const value = market.values(holding, occurredAt!, day);
    if (!value) continue;
    const existing = flows.get(day);
    flows.set(day, existing ? mapAmounts((c) => existing[c].plus(value[c])) : value);
  }
  return flows;
}

/** 推算出的出入金以美元保存。用户更正过的保留归类，只更新金额。 */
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
  await tx.delete(cashFlows).where(and(scope, eq(cashFlows.corrected, false)));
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
      derived.map(({ day, source, category, amount }) => ({
        accountId,
        date: day,
        source,
        category,
        amount: amount.USD.toString(),
        instrumentId: usd!.id,
      })),
    )
    .onConflictDoUpdate({
      target: [cashFlows.accountId, cashFlows.date],
      targetWhere: sql`${cashFlows.source} <> 'platform'`,
      set: { amount: sql`excluded.amount`, source: sql`excluded.source` },
    });
}

/** 还没有算到今天的账户，包括有新快照的、价格或汇率有变化的，以及过了零点的。 */
export function listStale(db: Database | Transaction) {
  return db
    .select({ id: accounts.id, name: accounts.name, computedThrough: accounts.computedThrough })
    .from(accounts)
    .where(lt(accounts.computedThrough, toDay(new Date())))
    .orderBy(accounts.id);
}

/**
 * 补算还没有算到今天的账户，返回结果和失败的账户。
 * 最后算过的那天用的可能是盘中价，所以从那天开始。
 */
export async function recomputeStale(
  deps: RecomputeDeps,
  stale?: Awaited<ReturnType<typeof listStale>>,
) {
  const result: RunResult = { done: 0, problems: [] };
  const failedIds: number[] = [];
  for (const { id, name, computedThrough } of stale ?? (await listStale(deps.db))) {
    try {
      await recomputeAccount(deps, id, { from: computedThrough! });
      result.done += 1;
    } catch (error) {
      console.error(`账户 ${id} 的每日数据计算失败，稍后重试`, error);
      failedIds.push(id);
      result.problems.push({ subject: name, message: "计算时出现意外错误，稍后会重试。" });
    }
  }
  return { ...result, failedIds };
}
