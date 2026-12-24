import { asc, eq, isNull, min } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { toDay } from "../calendar";
import { accounts, backfills, snapshots } from "../db/schema";
import { listStale } from "../portfolio/recompute";
import { listPriced } from "../prices/refresh";
import type { PositionProvider } from "../providers/types";
import type { RerunKind } from "./engine";
import { groupProblems, latestRuns, type JobKind } from "./runs";

/** 只有运行中的引擎才知道的状态。 */
export interface EngineState {
  /** 在排队、等待重试或正在更新的账户。 */
  syncing: Set<number>;
  requested: RerunKind[];
  nextRatesAt: Date;
}

const iso = (moment: Date | null | undefined) => moment?.toISOString();
const earliest = (moments: (Date | null)[]) =>
  iso(moments.flatMap((moment) => moment ?? []).toSorted((a, b) => a.getTime() - b.getTime())[0]);

/** 各种后台任务现在的状态：在不在运行、上次的结果、下次的时间，以及有哪些问题。 */
export async function getJobStatus(
  tx: Transaction,
  findProvider: (id: string) => PositionProvider,
  { syncing, requested, nextRatesAt }: EngineState,
  now: Date,
) {
  const { finished, running } = await latestRuns(tx);
  const overall = (kind: JobKind) => {
    const last = finished.find((run) => run.kind === kind);
    return {
      busy: running.some((run) => run.kind === kind) || requested.some((other) => other === kind),
      last: last && {
        at: last.finishedAt!.toISOString(),
        outcome: last.outcome!,
        error: last.error ?? undefined,
      },
    };
  };

  const rows = await tx.select().from(accounts).orderBy(asc(accounts.createdAt), asc(accounts.id));
  const synced = rows.flatMap((account) => {
    const { id, name, providerId, status } = account;
    const nextSyncAt = status === "active" ? account.nextSyncAt : null;
    const { auth } = findProvider(providerId);
    if (auth.type === "none") return [];
    return {
      id,
      name,
      providerId,
      status,
      busy: syncing.has(id),
      /** 平台授权失效后只能重新授权。API key 可能只是改了权限，所以可以用原来的再试。 */
      canSync: status === "active" || (status === "reauth_required" && auth.type === "fields"),
      lastSuccessAt: iso(account.lastSuccessAt),
      lastError: account.lastError ?? undefined,
      nextSyncAt,
    };
  });

  const starts = tx
    .select({ accountId: snapshots.accountId, first: min(snapshots.takenAt).as("first") })
    .from(snapshots)
    .groupBy(snapshots.accountId)
    .as("starts");
  const unfinished = await tx
    .select({ task: backfills, name: accounts.name, status: accounts.status, first: starts.first })
    .from(backfills)
    .innerJoin(accounts, eq(accounts.id, backfills.accountId))
    .leftJoin(starts, eq(starts.accountId, backfills.accountId))
    .where(isNull(backfills.finishedAt))
    .orderBy(asc(backfills.accountId));

  const priced = await listPriced(tx);
  const failing = priced.filter(({ priceError }) => priceError !== null);
  const stale = await listStale(tx);
  return {
    sync: {
      ...overall("sync"),
      nextAt: earliest(synced.map(({ nextSyncAt }) => nextSyncAt)),
      accounts: synced.map(({ nextSyncAt, ...account }) => ({
        ...account,
        nextAt: iso(nextSyncAt),
      })),
    },
    backfill: {
      ...overall("backfill"),
      tasks: unfinished.map(({ task, name, status, first }) => ({
        accountId: task.accountId,
        name,
        since: task.since,
        /** 已经补到哪天。 */
        reached: first ? toDay(first) : undefined,
        lastError: task.lastError ?? undefined,
        busy: running.some((run) => run.kind === "backfill" && run.accountId === task.accountId),
        /** 账户停用或需要重新连接时，要等它恢复。 */
        isPaused: status !== "active",
        retryAt: task.retryAt && task.retryAt > now ? iso(task.retryAt) : undefined,
      })),
    },
    prices: {
      ...overall("prices"),
      count: priced.length,
      // 没有时间的马上就会取。
      nextAt: earliest(priced.map(({ nextPriceAt }) => nextPriceAt ?? now)),
      failing: groupProblems(
        failing.map(({ symbol, priceError }) => ({ subject: symbol, message: priceError! })),
      ).map((group) => ({
        ...group,
        since: earliest(
          failing
            .filter(({ priceError }) => priceError === group.message)
            .map(({ priceFailedSince }) => priceFailedSince),
        ),
      })),
    },
    rates: { ...overall("rates"), nextAt: iso(nextRatesAt) },
    recompute: {
      ...overall("recompute"),
      /** 还没有算到今天的账户。 */
      waiting: stale.map(({ name }) => name),
    },
  };
}
