import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { eq, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { expect, test, vi } from "vite-plus/test";
import { connectAccount, type SyncDeps } from "../accounts/sync";
import { accounts, snapshots } from "../db/schema";
import { type Cleanup, createTestDatabase } from "../db/testing";
import { CredentialsError, RateLimitedError } from "../providers/errors";
import { createMemoryProvider, replay } from "../providers/testing";
import { getJobs, JobEngine, replaceJobs } from "./engine";

async function setup(onTestFinished: Cleanup) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { provider, state } = createMemoryProvider();
  const { db, url } = await createTestDatabase(onTestFinished);
  const { fetch } = replay({});
  const deps: SyncDeps = { db, key: randomBytes(32), fetch, findProvider: () => provider };
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  state.calls = 0;
  const start = async () => {
    const engine = new JobEngine(url, deps);
    await engine.start();
    onTestFinished(() => engine.stop(0).catch(() => {}));
    return engine;
  };
  /** 连接后 1 分钟内不能再次更新，测试里直接跳过。 */
  const unblock = () => db.update(accounts).set({ blockedUntil: null });
  const makeDue = () =>
    db.update(accounts).set({ blockedUntil: null, nextSyncAt: new Date(Date.now() - 1000) });
  const idle = (engine: JobEngine) =>
    vi.waitFor(async () => expect((await engine.syncingAccounts()).size).toBe(0), 8_000);
  const countSnapshots = () => db.$count(snapshots);
  return { db, url, id, state, start, unblock, makeDue, idle, countSnapshots };
}

test.concurrent("同时触发多次，只执行一次", async ({ onTestFinished }) => {
  const { id, state, start, unblock, idle, countSnapshots } = await setup(onTestFinished);
  const engine = await start();
  await unblock();
  state.beforeReply = () => sleep(300);
  const requests = Array.from({ length: 10 }, () => engine.requestSync(id));
  expect(new Set((await Promise.all(requests)).map((r) => r.state))).toEqual(new Set(["syncing"]));
  await vi.waitFor(() => expect(state.calls).toBe(1), 5_000);
  expect(await engine.requestSync(id)).toEqual({ state: "syncing" });
  await idle(engine);
  expect(state.calls).toBe(1);
  expect(await countSnapshots()).toBe(2);
});

test.concurrent("到时间的账户自动更新，没到时间和停用的不更新", async ({ onTestFinished }) => {
  const { db, id, state, start, makeDue, idle } = await setup(onTestFinished);
  const engine = await start();
  await engine.enqueueDue();
  await sleep(1_500);
  expect(state.calls).toBe(0);

  await makeDue();
  await db.update(accounts).set({ status: "disabled" }).where(eq(accounts.id, id));
  await engine.enqueueDue();
  expect((await engine.syncingAccounts()).size).toBe(0);

  await db.update(accounts).set({ status: "active" }).where(eq(accounts.id, id));
  await engine.enqueueDue();
  await idle(engine);
  expect(state.calls).toBe(1);
  await engine.enqueueDue();
  expect((await engine.syncingAccounts()).size).toBe(0);
});

test.concurrent("凭证失效后不自动更新，改好权限后手动更新就能用原来的 key 恢复", async ({
  onTestFinished,
}) => {
  const { db, id, state, start, unblock, idle, countSnapshots } = await setup(onTestFinished);
  const read = async () => (await db.select().from(accounts).where(eq(accounts.id, id)))[0]!;
  const engine = await start();
  await unblock();
  state.failWith = new CredentialsError("没有读取权限。");
  for (const calls of [1, 2]) {
    expect(await engine.requestSync(id)).toEqual({ state: "syncing" });
    await idle(engine);
    expect(state.calls).toBe(calls);
    expect(await read()).toMatchObject({ status: "reauth_required", nextSyncAt: null });
  }

  state.failWith = undefined;
  expect(await engine.requestSync(id)).toEqual({ state: "syncing" });
  await idle(engine);
  expect(await read()).toMatchObject({
    status: "active",
    lastError: null,
    nextSyncAt: expect.any(Date),
  });
  expect(await countSnapshots()).toBe(2);
});

test.concurrent("停用的账户不能手动更新，更新期间停用的保持停用", async ({ onTestFinished }) => {
  const { db, id, state, start, unblock, idle } = await setup(onTestFinished);
  const disable = () => db.update(accounts).set({ status: "disabled" }).where(eq(accounts.id, id));
  const engine = await start();
  await unblock();
  state.beforeReply = async () => {
    await disable();
  };
  await engine.requestSync(id);
  await idle(engine);
  expect(state.calls).toBe(1);
  expect((await db.select().from(accounts))[0]!.status).toBe("disabled");
  await unblock();
  expect(await engine.requestSync(id)).toEqual({ state: "unavailable" });
});

test.concurrent("手动更新遵守最短间隔和平台的限流时间", async ({ onTestFinished }) => {
  const { id, state, start, unblock, idle } = await setup(onTestFinished);
  const engine = await start();
  expect(await engine.requestSync(id)).toMatchObject({ state: "too_soon" });

  await unblock();
  const retryAt = new Date(Date.now() + 3_600_000);
  state.failWith = new RateLimitedError("请求过于频繁。", retryAt);
  await engine.requestSync(id);
  await idle(engine);
  expect(await engine.requestSync(id)).toEqual({ state: "too_soon", retryAt });
});

test.concurrent("停止时等正在跑的任务完成", async ({ onTestFinished }) => {
  const { id, state, start, unblock, countSnapshots } = await setup(onTestFinished);
  const engine = await start();
  await unblock();
  state.beforeReply = () => sleep(800);
  await engine.requestSync(id);
  await vi.waitFor(() => expect(state.calls).toBe(1), 5_000);
  await engine.stop();
  expect(await countSnapshots()).toBe(2);
});

test.concurrent("停止超时的任务，重启后重新执行", async ({ onTestFinished }) => {
  const { id, state, start, unblock, idle, countSnapshots } = await setup(onTestFinished);
  const first = await start();
  await unblock();
  let release = () => {};
  state.beforeReply = () => new Promise<void>((resolve) => (release = resolve));
  await first.requestSync(id);
  await vi.waitFor(() => expect(state.calls).toBe(1), 5_000);
  await first.stop(200);
  state.failWith = new Error("旧进程已经停止");
  release();
  await sleep(50);
  state.failWith = undefined;
  state.beforeReply = async () => {};
  await unblock();

  await idle(await start());
  expect(state.calls).toBe(2);
  expect(await countSnapshots()).toBe(2);
});

test.concurrent("进程崩溃时没做完的任务，重启后重新执行", async ({ onTestFinished }) => {
  const { db, url, id, state, start, unblock, idle } = await setup(onTestFinished);
  const engine = await start();
  await engine.stop();
  await unblock();
  // 取走任务后不再心跳，相当于进程被强制结束。
  const crashed = new PgBoss({ connectionString: url, schedule: false, supervise: false });
  await crashed.start();
  onTestFinished(() => crashed.stop({ graceful: false }));
  await crashed.send("sync-account", { accountId: id }, { singletonKey: String(id) });
  expect(await crashed.fetch("sync-account")).toHaveLength(1);
  await db.execute(sql`
    update pgboss.job set heartbeat_on = now() - interval '5 minutes' where name = 'sync-account'
  `);
  await crashed.supervise("sync-account");

  await idle(await start());
  expect(state.calls).toBe(1);
});

test.concurrent("做完的任务再多，也能看到正在更新的账户", async ({ onTestFinished }) => {
  const { url, id, state, start, unblock, idle } = await setup(onTestFinished);
  await (await start()).stop();
  // 做完的任务会保留几天。pg-boss 一次最多返回 1000 个，所以放 1001 个。
  const boss = new PgBoss({ connectionString: url, schedule: false, supervise: false });
  await boss.start();
  onTestFinished(() => boss.stop({ graceful: false }));
  const finished = Array.from({ length: 1001 }, (_, n) => ({
    data: { accountId: -1 },
    singletonKey: `finished-${n}`,
  }));
  await boss.insert("sync-account", finished);
  const taken = await boss.fetch("sync-account", { batchSize: finished.length });
  expect(taken).toHaveLength(finished.length);
  await boss.complete(
    "sync-account",
    taken.map((job) => job.id),
  );

  const engine = await start();
  await unblock();
  let release = () => {};
  state.beforeReply = () => new Promise<void>((resolve) => (release = resolve));
  await engine.requestSync(id);
  await vi.waitFor(() => expect(state.calls).toBe(1), 5_000);
  expect(await engine.syncingAccounts()).toEqual(new Set([id]));
  release();
  await idle(engine);
});

test.concurrent("热更新重新启动时，先停掉原来的引擎，同时启动几次也只留一个", async ({
  onTestFinished,
}) => {
  const { start } = await setup(onTestFinished);
  const running = new Set<JobEngine>();
  let most = 0;
  const create = async () => {
    const engine = await start();
    running.add(engine);
    most = Math.max(most, running.size);
    const stop = engine.stop.bind(engine);
    vi.spyOn(engine, "stop").mockImplementation(async (timeout) => {
      await stop(timeout);
      running.delete(engine);
    });
    return engine;
  };
  await Promise.all([replaceJobs(create), replaceJobs(create)]);
  const last = await replaceJobs(create);
  expect(most).toBe(1);
  expect([...running]).toEqual([last]);
  expect(getJobs()).toBe(last);

  // 有一次启动失败时，不影响下一次。
  await expect(replaceJobs(() => Promise.reject(new Error("启动失败")))).rejects.toThrow();
  const recovered = await replaceJobs(create);
  expect(getJobs()).toBe(recovered);
});
