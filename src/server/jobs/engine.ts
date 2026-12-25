import { and, eq, lte, min } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { dueBackfills, runBackfill } from "../accounts/backfill";
import { syncAccount, type SyncDeps } from "../accounts/sync";
import { accounts, fxRates } from "../db/schema";
import { reconcile } from "../portfolio/reconcile";
import { listStale, recomputeStale } from "../portfolio/recompute";
import {
  ensureBenchmarks,
  expirePrices,
  listDuePrices,
  refreshDuePrices,
  refreshFxRates,
} from "../prices/refresh";
import { closeInterruptedRuns, pruneRuns, trackRun } from "./runs";

const SYNC = "sync-account";
const TICK = 30_000;
/** 比 Nitro 的停止时限（SERVER_SHUTDOWN_TIMEOUT）短，留时间关闭连接。 */
const STOP_TIMEOUT = 25_000;
/** 热更新时等旧的引擎多久。没做完的由新的引擎接着做。 */
const HANDOVER_TIMEOUT = 3_000;
const FX_INTERVAL = 6 * 3_600_000;
const FX_RETRY = 10 * 60_000;
/** 重算失败多半是数据或程序的问题，不用每一轮都试。 */
const RECOMPUTE_RETRY = 5 * 60_000;
const PRUNE_INTERVAL = 24 * 3_600_000;

/** 可以由用户要求马上执行的任务。账户同步和补历史按账户触发，不在这里。 */
export type RerunKind = "prices" | "rates" | "recompute";

export type SyncRequest =
  | { state: "syncing" }
  | { state: "too_soon"; retryAt: Date }
  | { state: "unavailable" };

/** 后台任务。定时和手动更新走同一个队列，跑在应用进程内。 */
export class JobEngine {
  readonly #boss: PgBoss;
  readonly #deps: SyncDeps;
  readonly #stopping = new AbortController();
  #timer: NodeJS.Timeout | undefined;
  #refreshing: Promise<void> | undefined;
  #backfilling: Promise<void> | undefined;
  #nextFxAt = 0;
  #nextPruneAt = 0;
  /** 重算失败的账户什么时候再试。 */
  readonly #recomputeRetryAt = new Map<number, number>();
  readonly #requested = new Map<RerunKind, Promise<void>>();

  constructor(connectionString: string, deps: SyncDeps) {
    this.#deps = deps;
    this.#boss = new PgBoss({ connectionString, schedule: false });
    this.#boss.on("error", (error) => console.error("后台任务出错", error));
  }

  async start() {
    await closeInterruptedRuns(this.#deps.db);
    await this.#boss.start();
    await this.#boss.createQueue(SYNC, {
      // 同一账户在排队、等待重试和执行中合计只有一个任务。
      policy: "exclusive",
      // 平台错误记在账户上，不算任务失败。这里的重试只针对进程崩溃或被强制停止。
      retryLimit: 3,
      heartbeatSeconds: 30,
      expireInSeconds: 600,
    });
    await this.#boss.work<{ accountId: number }>(
      SYNC,
      { localConcurrency: 4, pollingIntervalSeconds: 1 },
      async ([job]) => this.#sync(job!.data.accountId, job!.signal),
    );
    const tick = () => {
      this.enqueueDue().catch((error: unknown) => console.error("安排更新失败", error));
      void this.refreshPrices();
      void this.runBackfills();
      this.#prune().catch((error: unknown) => console.error("清理运行记录失败", error));
    };
    tick();
    this.#timer = setInterval(tick, TICK);
  }

  async #prune() {
    if (Date.now() < this.#nextPruneAt) return;
    this.#nextPruneAt = Date.now() + PRUNE_INTERVAL;
    await pruneRuns(this.#deps.db);
  }

  /** 停止时没有做完的会在下次启动后接着做，不算出错。 */
  #report(message: string) {
    return (error: unknown) => {
      if (!this.#stopping.signal.aborted) console.error(message, error);
    };
  }

  /** 更新到时间的价格和汇率。该不该更新由数据库里的时间决定，中断后下一轮会补上，所以不需要排队。 */
  refreshPrices() {
    this.#refreshing ??= this.#refreshPrices()
      .catch(this.#report("更新价格失败"))
      .finally(() => (this.#refreshing = undefined));
    return this.#refreshing;
  }

  async #refreshPrices() {
    const { db, fetch } = this.#deps;
    const { signal } = this.#stopping;
    if (signal.aborted) return;
    const deps = { db, fetch, signal };
    if (Date.now() >= this.#nextFxAt) {
      const { problems } = await trackRun(db, { kind: "rates", signal }, () =>
        refreshFxRates(deps),
      );
      this.#nextFxAt = Date.now() + (problems.length === 0 ? FX_INTERVAL : FX_RETRY);
    }
    await ensureBenchmarks(db);
    const due = await listDuePrices(db);
    if (due.length > 0) {
      await trackRun(db, { kind: "prices", signal }, () => refreshDuePrices(deps, due));
    }
    await this.#recompute();
  }

  async #recompute() {
    const { db } = this.#deps;
    const stale = (await listStale(db)).filter(
      ({ id }) => Date.now() >= (this.#recomputeRetryAt.get(id) ?? 0),
    );
    if (stale.length === 0) return;
    const run = { kind: "recompute", signal: this.#stopping.signal } as const;
    const { failedIds } = await trackRun(db, run, () => recomputeStale(this.#deps, stale));
    for (const { id } of stale) this.#recomputeRetryAt.delete(id);
    for (const id of failedIds) this.#recomputeRetryAt.set(id, Date.now() + RECOMPUTE_RETRY);
  }

  /** 用户要求马上执行，不等它完成。同一种任务还没有做完时不重复执行。 */
  rerun(kind: RerunKind, { onlyFailed = false } = {}) {
    if (this.#requested.has(kind)) return;
    const run = async () => {
      // 正在进行的一轮会改写下次更新的时间，等它结束再改。
      await this.#refreshing;
      if (kind === "prices") await expirePrices(this.#deps.db, { onlyFailed });
      if (kind === "rates") this.#nextFxAt = 0;
      if (kind === "recompute") this.#recomputeRetryAt.clear();
      await this.refreshPrices();
    };
    this.#requested.set(
      kind,
      run()
        .catch(this.#report("手动执行任务失败"))
        .finally(() => this.#requested.delete(kind)),
    );
  }

  /** 用户要求过、还没有做完的任务。 */
  get requested(): RerunKind[] {
    return [...this.#requested.keys()];
  }

  get nextRatesAt() {
    return new Date(Math.max(this.#nextFxAt, Date.now()));
  }

  /** 接着补还没补完的历史。进度就是数据库里最早的快照，所以和价格一样不需要排队。 */
  runBackfills() {
    this.#backfilling ??= this.#runBackfills()
      .catch(this.#report("补历史失败"))
      .finally(() => (this.#backfilling = undefined));
    return this.#backfilling;
  }

  async #runBackfills() {
    const { signal } = this.#stopping;
    for (const accountId of await dueBackfills(this.#deps.db)) {
      if (signal.aborted) return;
      await trackRun(this.#deps.db, { kind: "backfill", accountId, signal }, async () => {
        const { saved, error } = await runBackfill({ ...this.#deps, signal }, accountId, (day) =>
          this.settleHistory(day),
        );
        signal.throwIfAborted();
        return { done: saved, problems: error ? [{ message: error.message }] : [] };
      });
    }
  }

  /** 有新资产时调用。正在进行的一轮可能在资产入库之前就开始了，所以等它结束后再跑一轮。 */
  async refreshNewInstruments() {
    await this.#refreshing;
    await this.refreshPrices();
  }

  /** 加入以前的数据后调用，day 是最早的日期。它早于已有的汇率时，汇率也要重新取。 */
  async settleHistory(day: string) {
    const [earliest] = await this.#deps.db.select({ day: min(fxRates.date) }).from(fxRates);
    await this.#refreshing;
    if (!earliest?.day || day < earliest.day) this.#nextFxAt = 0;
    await this.refreshPrices();
  }

  /** 录入以前的投入后调用。已有的汇率不够早时，把那天起的汇率取回来。 */
  async coverRates(day: string) {
    const [earliest] = await this.#deps.db.select({ day: min(fxRates.date) }).from(fxRates);
    if (!earliest?.day || day < earliest.day) await this.settleHistory(day);
  }

  /** 同步成功后调用：取到新资产的价格，算出每日数据，再和平台总额核对。 */
  async settleAccount(accountId: number) {
    await this.refreshNewInstruments();
    await reconcile(this.#deps.db, accountId);
  }

  /** 用户在页面上连接账户后调用，不等它完成。中断时由后台的下一轮补算。 */
  settleInBackground(accountId: number) {
    this.settleAccount(accountId).catch((error: unknown) =>
      console.error(`账户 ${accountId} 的收益计算失败`, error),
    );
  }

  /** 等正在跑的任务完成。超时的任务会中断，下次启动后重新执行。 */
  async stop(timeout = STOP_TIMEOUT) {
    clearInterval(this.#timer);
    this.#stopping.abort();
    await Promise.all([this.#refreshing, this.#backfilling, ...this.#requested.values()]);
    await this.#boss.stop({ graceful: true, timeout });
  }

  async #sync(accountId: number, signal: AbortSignal) {
    const account = await this.#findAccount(accountId);
    if (!account || !this.#canSync(account) || isBlocked(account)) return;
    await trackRun(this.#deps.db, { kind: "sync", accountId, signal }, async () => {
      const error = await syncAccount({ ...this.#deps, signal }, accountId);
      signal.throwIfAborted();
      if (error) return { done: 0, problems: [{ message: error.message }] };
      await this.settleAccount(accountId);
      return { done: 1, problems: [] };
    });
  }

  async #findAccount(accountId: number) {
    const { db } = this.#deps;
    const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    return account;
  }

  /** 凭证失效的也可以手动更新：在平台上改好权限以后，原来的 key 就能用。 */
  #canSync({ providerId, status }: Pick<typeof accounts.$inferSelect, "providerId" | "status">) {
    return status !== "disabled" && this.#deps.findProvider(providerId).auth.type !== "none";
  }

  async #enqueue(accountId: number) {
    // 已有任务时返回 null，那个任务就是调用方想要的。
    await this.#boss.send(SYNC, { accountId }, { singletonKey: String(accountId) });
  }

  async enqueueDue(now = new Date()) {
    const due = await this.#deps.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.status, "active"), lte(accounts.nextSyncAt, now)));
    for (const { id } of due) await this.#enqueue(id);
  }

  /** 手动更新。已经在跑时不重复执行，太频繁时告诉调用方要等到什么时候。 */
  async requestSync(accountId: number): Promise<SyncRequest> {
    if ((await this.syncingAccounts()).has(accountId)) return { state: "syncing" };
    const account = await this.#findAccount(accountId);
    if (!account || !this.#canSync(account)) return { state: "unavailable" };
    if (isBlocked(account)) return { state: "too_soon", retryAt: account.blockedUntil };
    await this.#enqueue(accountId);
    return { state: "syncing" };
  }

  async syncingAccounts() {
    // 做完的任务会保留 7 天，而一次最多返回 1000 个，从旧的开始，所以只查没有做完的。
    // 先查排队的再查正在执行的，这样查的过程中刚开始执行的也不会漏掉。
    const queued = await this.#boss.findJobs<{ accountId: number }>(SYNC, { queued: true });
    const active = await this.#boss.findJobs<{ accountId: number }>(SYNC, {
      where: { state: "active" },
    });
    return new Set([...queued, ...active].map((job) => job.data.accountId));
  }
}

function isBlocked<T extends { blockedUntil: Date | null }>(
  account: T,
): account is T & { blockedUntil: Date } {
  return account.blockedUntil !== null && account.blockedUntil > new Date();
}

/** 启动插件和页面代码可能被打包成两份模块，所以放在 globalThis 上共用同一个实例。 */
const shared = globalThis as {
  tickfolioJobs?: JobEngine;
  tickfolioHandover?: Promise<unknown>;
};

/**
 * 停掉原来的引擎，再启动新的。
 * 开发时每次热更新都会重新执行启动插件，有时同时执行两次，而且不会关闭原来的。
 * 几个引擎同时运行会重复请求平台，触发限流，所以要排队，保证只有一个在运行。
 */
export function replaceJobs(create: () => Promise<JobEngine>) {
  const previous = shared.tickfolioHandover ?? Promise.resolve();
  const handover = previous
    .then(() => shared.tickfolioJobs?.stop(HANDOVER_TIMEOUT))
    .catch((error: unknown) => console.error("停止原来的后台任务失败", error))
    .then(async () => (shared.tickfolioJobs = await create()));
  shared.tickfolioHandover = handover;
  return handover;
}

export function getJobs() {
  if (!shared.tickfolioJobs) throw new Error("后台任务还没有启动");
  return shared.tickfolioJobs;
}
