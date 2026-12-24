import { and, asc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import { addDays, toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, backfills, instruments, positions, snapshots } from "../db/schema";
import { lockAccount, markStale } from "../portfolio/stale";
import { LEAD_DAYS } from "../prices/refresh";
import { type ProviderError, toProviderError } from "../providers/errors";
import type { HistoryDay } from "../providers/types";
import { writePlatformCashFlows, writeSnapshot } from "./snapshots";
import { findAccount, loadCredentials, recordFailure, type SyncDeps } from "./sync";

/** 攒够这么多天保存一次。中断时最多重取这么多天。 */
const BATCH = 20;
const RETRY_AFTER = 30 * 60_000;

function retryAtOf(error: ProviderError) {
  switch (error.kind) {
    // 账户会停用到用户重新连接为止，之后马上接着补。
    case "credentials":
      return null;
    case "rate_limited":
      return error.retryAt;
    case "temporary":
      return new Date(Date.now() + RETRY_AFTER);
  }
}

/** 从某天开始补历史。已经在补的改用新的日期。 */
export async function requestBackfill(db: Database, accountId: number, since: string) {
  const task = { since, retryAt: null, blockedUntil: null, lastError: null, finishedAt: null };
  await db
    .insert(backfills)
    .values({ accountId, ...task })
    .onConflictDoUpdate({ target: backfills.accountId, set: task });
}

/** 不等到自动重试的时间，马上可以接着补。平台限流时不改，返回要等到什么时候。 */
export async function retryBackfill(db: Database, accountId: number, now = new Date()) {
  const task = eq(backfills.accountId, accountId);
  const [current] = await db.select().from(backfills).where(task);
  if (current?.blockedUntil && current.blockedUntil > now) return current.blockedUntil;
  await db.update(backfills).set({ retryAt: null }).where(task);
  return undefined;
}

/** 停止补历史，已经补上的保留。 */
export async function stopBackfill(db: Database, accountId: number) {
  await db.delete(backfills).where(eq(backfills.accountId, accountId));
}

/** 现在可以接着补的账户。 */
export async function dueBackfills(db: Database, now = new Date()) {
  const rows = await db
    .select({ accountId: backfills.accountId })
    .from(backfills)
    .innerJoin(accounts, eq(accounts.id, backfills.accountId))
    .where(
      and(
        isNull(backfills.finishedAt),
        eq(accounts.status, "active"),
        or(isNull(backfills.retryAt), lte(backfills.retryAt, now)),
      ),
    )
    .orderBy(asc(backfills.accountId));
  return rows.map((row) => row.accountId);
}

/** 保存连续的几天。这几天紧接在已有的数据之前，所以不论停在哪里，历史中间都没有缺口。 */
async function saveDays(db: Database, accountId: number, days: HistoryDay[]) {
  const oldest = toDay(days.at(-1)!.takenAt);
  await db.transaction(async (tx) => {
    await lockAccount(tx, accountId);
    for (const { takenAt, positions: held, cashFlows } of days) {
      await writeSnapshot(tx, { accountId, takenAt, source: "backfill", positions: held });
      await writePlatformCashFlows(tx, accountId, cashFlows);
    }
    await markStale(tx, oldest, eq(accounts.id, accountId));
    // 已有的价格不够早时，让价格任务马上重新取一次。已经卖掉的资产也要取。
    const held = tx
      .select({ id: positions.instrumentId })
      .from(positions)
      .innerJoin(snapshots, eq(snapshots.id, positions.snapshotId))
      .where(eq(snapshots.accountId, accountId));
    await tx
      .update(instruments)
      .set({ nextPriceAt: null, pricesSince: null })
      .where(
        and(
          inArray(instruments.id, held),
          gt(instruments.pricesSince, addDays(oldest, -LEAD_DAYS)),
        ),
      );
  });
  return oldest;
}

/**
 * 接着上次停下的地方往前补，直到补完、出错或收到停止信号。
 * 每保存一批就调用 onSaved，参数是补到的日期。返回补了几天，以及停下来的原因。
 */
export async function runBackfill(
  deps: SyncDeps,
  accountId: number,
  onSaved: (day: string) => Promise<unknown>,
): Promise<{ saved: number; error?: ProviderError }> {
  const { db } = deps;
  const task = eq(backfills.accountId, accountId);
  const [current] = await db.select().from(backfills).where(task);
  const [earliest] = await db
    .select({ takenAt: snapshots.takenAt })
    .from(snapshots)
    .where(eq(snapshots.accountId, accountId))
    .orderBy(asc(snapshots.takenAt))
    .limit(1);
  const account = await findAccount(deps, accountId);
  const provider = deps.findProvider(account.providerId);
  let saved = 0;
  if (!current || !earliest || !provider.history) return { saved };
  const { since } = current;
  const unchanged = and(task, eq(backfills.since, since));

  let days: HistoryDay[] = [];
  /** 用户可能已经停止、改了日期，或者删除了账户，这时返回 false。 */
  const flush = async () => {
    if ((await db.$count(backfills, unchanged)) === 0) return false;
    if (days.length === 0) return true;
    const reached = await saveDays(db, accountId, days);
    saved += days.length;
    days = [];
    // 正在停止时只保存，价格和收益由下次启动后补算。
    if (!deps.signal?.aborted) await onSaved(reached);
    return true;
  };

  try {
    const credentials = await loadCredentials(deps, accountId, provider);
    const signal = deps.signal ?? new AbortController().signal;
    const ctx = { credentials, fetch: deps.fetch, signal, now: new Date() };
    const range = { since, before: earliest.takenAt };
    for await (const day of provider.history.fetch(ctx, range)) {
      days.push(day);
      if (days.length >= BATCH && !(await flush())) return { saved };
    }
    if (await flush()) {
      await db.update(backfills).set({ finishedAt: new Date(), lastError: null }).where(unchanged);
    }
    return { saved };
  } catch (cause) {
    // 出错之前取到的几天是连续的，先保存。
    await flush();
    if (deps.signal?.aborted) return { saved };
    const error = toProviderError(cause);
    console.error(`账户 ${accountId}（${provider.name}）补历史失败`, error);
    if (error.kind === "credentials") await recordFailure(deps, account, error);
    await db
      .update(backfills)
      .set({
        retryAt: retryAtOf(error),
        blockedUntil: error.kind === "rate_limited" ? error.retryAt : null,
        lastError: error.message,
      })
      .where(unchanged);
    return { saved, error };
  }
}
