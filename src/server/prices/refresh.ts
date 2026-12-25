import { and, eq, gt, inArray, isNotNull, isNull, min, ne, or, sql } from "drizzle-orm";
import { ensureInstruments, type Transaction } from "../accounts/snapshots";
import { addDays, toDay } from "../calendar";
import type { Database } from "../db/client";
import {
  accounts,
  cashFlows,
  contributions,
  fxRates,
  instruments,
  positions,
  prices,
  snapshots,
  splits,
} from "../db/schema";
import { describeError, type RunResult } from "../jobs/runs";
import { lockAllAccounts, markPriceChange, markStale } from "../portfolio/stale";
import { NoQuotesError, TemporaryError } from "../providers/errors";
import { benchmarkRefs } from "./benchmarks";
import { fxSourceGroups } from "./fx";
import { PLATFORM } from "./platform";
import { isMarket, nextCryptoCheck, nextFundCheck, nextStockCheck } from "./sessions";
import { firstSuccess, sourcesFor } from "./sources";
import type { PriceHistory, SourceContext } from "./types";

type InstrumentRow = typeof instruments.$inferSelect;
export interface PriceDeps {
  db: Database;
  fetch: typeof fetch;
  signal?: AbortSignal;
}

/** 重新取最近几天，补上遗漏的交易日和被更正的价格。 */
const OVERLAP_DAYS = 7;
/** 往前多取几天，保证最早那天遇到长假也有价格可用。 */
export const LEAD_DAYS = 14;
const RETRY_AFTER = 5 * 60_000;
/** 每条汇率有 4 个参数，Postgres 一条语句最多 65535 个。几年的汇率要分批写入。 */
const FX_BATCH = 10_000;
const CONCURRENCY = 4;

function nextCheck({ kind, market }: InstrumentRow, now: Date) {
  if ((kind === "stock" || kind === "index") && isMarket(market))
    return nextStockCheck(market, now);
  return kind === "fund" ? nextFundCheck(now) : nextCryptoCheck(now);
}

/** 每个账户最新快照里的资产，也就是现在还持有的。 */
const heldInstruments = sql`(
  select ${positions.instrumentId} from ${positions}
  where ${positions.snapshotId} in (
    select newest.id from ${accounts} cross join lateral (
      select ${snapshots.id} from ${snapshots} where ${snapshots.accountId} = ${accounts.id}
      order by ${snapshots.takenAt} desc, ${snapshots.id} desc limit 1
    ) newest
  )
)`;

/** 指数从最早的快照开始取。还没有快照时不需要。 */
async function benchmarksNeededFrom(db: Database) {
  const [earliest] = await db.select({ first: min(snapshots.takenAt) }).from(snapshots);
  return earliest?.first ? addDays(toDay(earliest.first), -LEAD_DAYS) : undefined;
}

/** 添加用来比较的指数。有了更早的快照时，让它们马上重新取一次。 */
export async function ensureBenchmarks(db: Database) {
  const needed = await benchmarksNeededFrom(db);
  if (!needed) return;
  const isIndex = eq(instruments.kind, "index");
  if ((await db.$count(instruments, isIndex)) < benchmarkRefs.length) {
    await db.transaction((tx) => ensureInstruments(tx, benchmarkRefs));
  }
  await db
    .update(instruments)
    .set({ nextPriceAt: null, pricesSince: null })
    .where(and(isIndex, gt(instruments.pricesSince, needed)));
}

/** 这个资产最早需要从哪天开始的价格。充值后马上卖掉的资产只出现在出入金里。 */
async function firstDayNeeded(
  db: Database,
  { id: instrumentId, kind }: Pick<InstrumentRow, "id" | "kind">,
  now: Date,
) {
  if (kind === "index") {
    return (await benchmarksNeededFrom(db)) ?? addDays(toDay(now), -LEAD_DAYS);
  }
  const [held] = await db
    .select({ first: min(snapshots.takenAt) })
    .from(positions)
    .innerJoin(snapshots, eq(snapshots.id, positions.snapshotId))
    .where(eq(positions.instrumentId, instrumentId));
  const [moved] = await db
    .select({ first: min(cashFlows.occurredAt) })
    .from(cashFlows)
    .where(eq(cashFlows.instrumentId, instrumentId));
  const moments = [now, held?.first, moved?.first].filter((moment) => moment != null);
  return addDays(toDay(moments.reduce((a, b) => (a < b ? a : b))), -LEAD_DAYS);
}

/** 保存价格，并标记受影响的账户。 */
async function saveHistory(
  db: Database,
  instrumentId: number,
  source: string,
  history: PriceHistory,
) {
  const toRow = (point: PriceHistory["closes"][number], isLatest: boolean) => ({
    instrumentId,
    date: point.day,
    price: point.price.toString(),
    currency: history.currency,
    source,
    isLatest,
    asOf: point.asOf,
  });
  const incoming = {
    price: sql`excluded.price`,
    currency: sql`excluded.currency`,
    source: sql`excluded.source`,
    asOf: sql`excluded.as_of`,
  };
  await db.transaction(async (tx) => {
    const changed: string[] = [];
    await lockAllAccounts(tx);
    if (history.closes.length > 0) {
      const rows = await tx
        .insert(prices)
        .values(history.closes.map((point) => toRow(point, false)))
        .onConflictDoUpdate({
          target: [prices.instrumentId, prices.date],
          targetWhere: sql`not ${prices.isLatest}`,
          set: incoming,
          // 手动填的价格不覆盖。没有变化的不更新，也就不用重算。
          setWhere: sql`${prices.source} <> 'manual' and (${prices.price}, ${prices.currency}) is distinct from (excluded.price, excluded.currency)`,
        })
        .returning({ date: prices.date });
      changed.push(...rows.map((row) => row.date));
    }
    if (history.latest) {
      const rows = await tx
        .insert(prices)
        .values(toRow(history.latest, true))
        .onConflictDoUpdate({
          target: [prices.instrumentId],
          targetWhere: sql`${prices.isLatest}`,
          set: { ...incoming, date: sql`excluded.date` },
          setWhere: sql`excluded.as_of >= ${prices.asOf}
            and (excluded.as_of, excluded.price) is distinct from (${prices.asOf}, ${prices.price})`,
        })
        .returning({ date: prices.date });
      changed.push(...rows.map((row) => row.date));
    }
    if (history.splits && history.splits.length > 0) {
      const rows = await tx
        .insert(splits)
        .values(
          history.splits.map(({ effectiveAt, ratio }) => ({
            instrumentId,
            effectiveAt,
            ratio: ratio.toString(),
          })),
        )
        .onConflictDoNothing()
        .returning();
      changed.push(...rows.map((row) => toDay(row.effectiveAt)));
    }
    const [changedFrom] = changed.toSorted();
    if (changedFrom) await markPriceChange(tx, instrumentId, changedFrom);
  });
}

/**
 * 主源缺了某些天的收盘价时，用备用源补上，否则那几天会沿用更早的价格。
 * 备用源失败时返回 false，不影响主源已经取到的价格。
 */
async function fillGaps(
  { db, signal }: PriceDeps,
  ctx: SourceContext,
  instrument: InstrumentRow,
  primary: string,
  missing: string[],
) {
  if (missing.length === 0) return true;
  const stored = await db
    .select({ date: prices.date })
    .from(prices)
    .where(
      and(
        eq(prices.instrumentId, instrument.id),
        eq(prices.isLatest, false),
        // 平台价可能是盘中的，不能当作已经补上。
        ne(prices.source, PLATFORM),
        inArray(prices.date, missing),
      ),
    );
  const known = new Set(stored.map(({ date }) => date));
  const gaps = missing.filter((day) => !known.has(day));
  const [first] = gaps;
  if (!first) return true;
  const backups = sourcesFor(instrument).filter(({ id }) => id !== primary);
  try {
    const { source, result } = await firstSuccess(backups, (backup) =>
      backup.load(ctx, instrument, first),
    );
    const closes = result.closes.filter(({ day }) => gaps.includes(day));
    await saveHistory(db, instrument.id, source, {
      currency: result.currency,
      closes,
      latest: closes.at(-1),
    });
    return true;
  } catch (error) {
    signal?.throwIfAborted();
    console.error(`${instrument.symbol} 在 ${gaps.join("、")} 的收盘价没有补上，稍后再试`, error);
    return false;
  }
}

/** 每个源都明确回答没有行情，没有一个是因为故障。 */
const hasNoQuotes = (error: unknown) =>
  error instanceof AggregateError && error.errors.every((cause) => cause instanceof NoQuotesError);

/**
 * 已经清仓的资产不再找行情，历史价格用平台报价。返回 false 表示它还在持有。
 * 记成已经取过，补录更早的持仓后会再试一次。
 */
async function giveUp(db: Database, instrumentId: number, from: string) {
  const rows = await db
    .update(instruments)
    .set({
      pricesSince: sql`coalesce(${instruments.pricesSince}, ${from}::date)`,
      nextPriceAt: null,
      priceError: null,
      priceFailedSince: null,
    })
    .where(and(eq(instruments.id, instrumentId), sql`${instruments.id} not in ${heldInstruments}`))
    .returning({ id: instruments.id });
  return rows.length > 0;
}

/** 更新一个资产的价格。所有源都失败时沿用旧价格，稍后再试，并返回原因。 */
async function refreshInstrument(deps: PriceDeps, instrument: InstrumentRow) {
  const now = new Date();
  const { db } = deps;
  const needed = await firstDayNeeded(db, instrument, now);
  const covered = instrument.pricesSince !== null && instrument.pricesSince <= needed;
  const from = covered ? addDays(toDay(now), -OVERLAP_DAYS) : needed;
  const ctx: SourceContext = { fetch: deps.fetch, signal: deps.signal, now };
  try {
    const { source, result } = await firstSuccess(sourcesFor(instrument), async (candidate) => {
      const history = await candidate.load(ctx, instrument, from);
      if (!history.latest) throw new NoQuotesError(`${candidate.id} 没有返回价格。`);
      return history;
    });
    await saveHistory(db, instrument.id, source, result);
    const complete = await fillGaps(deps, ctx, instrument, source, result.missing ?? []);
    await db
      .update(instruments)
      .set({
        nextPriceAt: nextCheck(instrument, now),
        // 没有补全时不记下，下次还从这天开始取。
        pricesSince: covered || !complete ? instrument.pricesSince : from,
        priceError: null,
        priceFailedSince: null,
      })
      .where(eq(instruments.id, instrument.id));
    return undefined;
  } catch (error) {
    // 应用正在停止，不是行情源的问题。
    deps.signal?.throwIfAborted();
    const isHolding = instrument.kind !== "index";
    if (isHolding && hasNoQuotes(error) && (await giveUp(db, instrument.id, from))) {
      return undefined;
    }
    const message = describeError(error);
    console.error(`${instrument.symbol} 的价格更新失败，沿用旧价格`, error);
    await db
      .update(instruments)
      .set({
        nextPriceAt: new Date(now.getTime() + RETRY_AFTER),
        priceError: message,
        priceFailedSince: sql`coalesce(${instruments.priceFailedSince}, ${now.toISOString()}::timestamptz)`,
      })
      .where(eq(instruments.id, instrument.id));
    return message;
  }
}

/** 需要更新价格的资产和指数。已经清仓的不再更新，但至少要取到一次历史价格，或者确认没有行情。 */
const isWanted = or(
  sql`${instruments.id} in ${heldInstruments}`,
  isNull(instruments.pricesSince),
  eq(instruments.kind, "index"),
);

/** 有行情源、需要更新价格的全部资产，不论到没到时间。 */
export async function listPriced(db: Database | Transaction) {
  const rows = await db.select().from(instruments).where(isWanted);
  return rows.filter((instrument) => sourcesFor(instrument).length > 0);
}

/** 到时间的资产。 */
export async function listDuePrices(db: Database) {
  const now = new Date();
  return (await listPriced(db)).filter(({ nextPriceAt }) => !nextPriceAt || nextPriceAt <= now);
}

/** 让这些资产马上到时间。 */
export async function expirePrices(db: Database, { onlyFailed }: { onlyFailed: boolean }) {
  await db
    .update(instruments)
    .set({ nextPriceAt: null })
    .where(and(isWanted, onlyFailed ? isNotNull(instruments.priceError) : undefined));
}

/** 更新到时间的资产。 */
export async function refreshDuePrices(deps: PriceDeps, due?: InstrumentRow[]): Promise<RunResult> {
  const queue = [...(due ?? (await listDuePrices(deps.db)))];
  const result: RunResult = { done: 0, problems: [] };
  // 停止时等每一路都结束，不留下还在写数据库的。
  const workers = await Promise.allSettled(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const message = await refreshInstrument(deps, next);
        if (message) result.problems.push({ subject: next.symbol, message });
        else result.done += 1;
      }
    }),
  );
  const broken = workers.find((worker) => worker.status === "rejected");
  if (broken) throw broken.reason;
  return result;
}

/** 更新汇率。某一组失败时沿用旧汇率，不影响另一组。 */
export async function refreshFxRates(deps: PriceDeps): Promise<RunResult> {
  const { db } = deps;
  const now = new Date();
  const ctx: SourceContext = { fetch: deps.fetch, signal: deps.signal, now };
  const [first] = await db.select({ takenAt: min(snapshots.takenAt) }).from(snapshots);
  // 以前的投入按当时的汇率换算。
  const [invested] = await db.select({ date: min(contributions.date) }).from(contributions);
  const [start] = [toDay(first?.takenAt ?? now), invested?.date ?? toDay(now)].toSorted();
  const needed = addDays(start!, -LEAD_DAYS);
  const outcome: RunResult = { done: 0, problems: [] };
  for (const { name, probe, sources } of fxSourceGroups) {
    const [earliest] = await db
      .select({ day: min(fxRates.date) })
      .from(fxRates)
      .where(eq(fxRates.currency, probe));
    const covered = earliest?.day && earliest.day <= addDays(needed, OVERLAP_DAYS);
    const from = covered ? addDays(toDay(now), -OVERLAP_DAYS) : needed;
    try {
      const { source, result } = await firstSuccess(sources, async (candidate) => {
        const rates = await candidate.load(ctx, from);
        if (rates.length === 0) throw new TemporaryError(`${candidate.id} 没有返回汇率。`);
        return rates;
      });
      await db.transaction(async (tx) => {
        await lockAllAccounts(tx);
        const changed: string[] = [];
        for (let offset = 0; offset < result.length; offset += FX_BATCH) {
          const rows = await tx
            .insert(fxRates)
            .values(
              result.slice(offset, offset + FX_BATCH).map(({ day, currency, perUsd }) => ({
                date: day,
                currency,
                perUsd: perUsd.toString(),
                source,
              })),
            )
            .onConflictDoUpdate({
              target: [fxRates.date, fxRates.currency],
              set: { perUsd: sql`excluded.per_usd`, source: sql`excluded.source` },
              setWhere: sql`${fxRates.perUsd} is distinct from excluded.per_usd`,
            })
            .returning({ date: fxRates.date });
          changed.push(...rows.map((row) => row.date));
        }
        const [changedFrom] = changed.toSorted();
        if (changedFrom) await markStale(tx, changedFrom);
      });
      outcome.done += 1;
    } catch (error) {
      deps.signal?.throwIfAborted();
      outcome.problems.push({ subject: name, message: describeError(error) });
      console.error("汇率更新失败，沿用旧汇率", error);
    }
  }
  return outcome;
}
