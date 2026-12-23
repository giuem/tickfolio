import { and, eq, lte } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { syncAccount, type SyncDeps } from "../accounts/sync";
import { accounts } from "../db/schema";

const SYNC = "sync-account";
const TICK = 30_000;
/** 比 Nitro 的停止时限（SERVER_SHUTDOWN_TIMEOUT）短，留时间关闭连接。 */
const STOP_TIMEOUT = 25_000;

export type SyncRequest =
  | { state: "syncing" }
  | { state: "too_soon"; retryAt: Date }
  | { state: "unavailable" };

/** 后台任务。定时和手动更新走同一个队列，跑在应用进程内。 */
export class JobEngine {
  readonly #boss: PgBoss;
  readonly #deps: SyncDeps;
  #timer: NodeJS.Timeout | undefined;

  constructor(connectionString: string, deps: SyncDeps) {
    this.#deps = deps;
    this.#boss = new PgBoss({ connectionString, schedule: false });
    this.#boss.on("error", (error) => console.error("后台任务出错", error));
  }

  async start() {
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
    const tick = () =>
      this.enqueueDue().catch((error: unknown) => console.error("安排更新失败", error));
    await tick();
    this.#timer = setInterval(() => void tick(), TICK);
  }

  /** 等正在跑的任务完成。超时的任务会中断，下次启动后重新执行。 */
  async stop(timeout = STOP_TIMEOUT) {
    clearInterval(this.#timer);
    await this.#boss.stop({ graceful: true, timeout });
  }

  async #sync(accountId: number, signal: AbortSignal) {
    const account = await this.#findAccount(accountId);
    if (account?.status !== "active" || isBlocked(account)) return;
    await syncAccount({ ...this.#deps, signal }, accountId);
    signal.throwIfAborted();
  }

  async #findAccount(accountId: number) {
    const { db } = this.#deps;
    const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
    return account;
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
    if (account?.status !== "active") return { state: "unavailable" };
    if (isBlocked(account)) return { state: "too_soon", retryAt: account.blockedUntil };
    await this.#enqueue(accountId);
    return { state: "syncing" };
  }

  async syncingAccounts() {
    const jobs = await this.#boss.findJobs<{ accountId: number }>(SYNC);
    const pending = jobs.filter((job) => ["created", "retry", "active"].includes(job.state));
    return new Set(pending.map((job) => job.data.accountId));
  }
}

function isBlocked<T extends { blockedUntil: Date | null }>(
  account: T,
): account is T & { blockedUntil: Date } {
  return account.blockedUntil !== null && account.blockedUntil > new Date();
}

/** 启动插件和页面代码可能被打包成两份模块，所以放在 globalThis 上共用同一个实例。 */
const shared = globalThis as { tickfolioJobs?: JobEngine };

export function setJobs(engine: JobEngine | undefined) {
  shared.tickfolioJobs = engine;
}

export function getJobs() {
  if (!shared.tickfolioJobs) throw new Error("后台任务还没有启动");
  return shared.tickfolioJobs;
}
