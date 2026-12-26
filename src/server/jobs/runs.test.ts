import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { retryBackfill } from "../accounts/backfill";
import { connectAccount, type SyncDeps } from "../accounts/sync";
import { accounts, backfills, instruments, jobRuns } from "../db/schema";
import { createTestDatabase, createTestDb } from "../db/testing";
import { benchmarkRefs } from "../prices/benchmarks";
import { TemporaryError } from "../providers/errors";
import { createMemoryProvider, replay, type Replies } from "../providers/testing";
import { JobEngine } from "./engine";
import { type JobKind, listRuns, pruneRuns, trackRun } from "./runs";
import { getJobStatus } from "./status";

const FRANKFURTER = { status: 200, body: { rates: { "2026-12-22": { CNY: 7, HKD: 7.8 } } } };

async function setup() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { provider, state } = createMemoryProvider();
  // 没有行情源的资产，这样启动时不会取价格。
  state.balances = {};
  const { db, url } = await createTestDatabase();
  const replies: Replies = {};
  const fetchMock: typeof fetch = (input, init) => replay(replies).fetch(input, init);
  const deps: SyncDeps = {
    db,
    key: randomBytes(32),
    fetch: fetchMock,
    findProvider: () => provider,
  };
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  await db.update(accounts).set({ blockedUntil: null });
  // 指数也当作已经取过。
  const nextPriceAt = new Date(Date.now() + 2 * 3_600_000);
  await db
    .insert(instruments)
    .values(benchmarkRefs.map((ref) => ({ ...ref, nextPriceAt, pricesSince: "2000-01-01" })));
  const start = async () => {
    const engine = new JobEngine(url, deps);
    await engine.start();
    onTestFinished(() => engine.stop(0).catch(() => {}));
    await engine.refreshPrices();
    return engine;
  };
  const read = (kind: JobKind) =>
    db.select().from(jobRuns).where(eq(jobRuns.kind, kind)).orderBy(asc(jobRuns.id));
  const finished = (kind: JobKind, count: number) =>
    vi.waitFor(async () => {
      const runs = await read(kind);
      expect(runs.filter((run) => run.finishedAt)).toHaveLength(count);
      return runs;
    }, 8_000);
  const readStatus = async (engine: JobEngine) => {
    const syncing = await engine.syncingAccounts();
    const { requested, nextRatesAt } = engine;
    const known = { syncing, requested, nextRatesAt };
    return db.transaction((tx) => getJobStatus(tx, () => provider, known, new Date()));
  };
  return { db, id, state, replies, start, read, finished, readStatus };
}

test("同步的结果记在运行记录里，平台报错也算失败", async () => {
  const { db, id, state, start, finished } = await setup();
  const engine = await start();
  state.failWith = new TemporaryError("平台在维护。");
  await engine.requestSync(id);
  expect(await finished("sync", 1)).toMatchObject([
    { accountId: id, outcome: "failure", failed: 1, error: "平台在维护。" },
  ]);
  state.failWith = undefined;
  await db.update(accounts).set({ blockedUntil: null });
  await vi.waitFor(async () => expect((await engine.syncingAccounts()).size).toBe(0), 5_000);
  await engine.requestSync(id);
  expect((await finished("sync", 2))[1]).toMatchObject({ outcome: "success", error: null });
});

test("没有到时间的任务不留记录，手动执行时马上执行", async () => {
  const { replies, start, read, finished, readStatus } = await setup();
  const engine = await start();
  expect(await read("rates")).toMatchObject([{ outcome: "failure", done: 0, failed: 2 }]);
  await engine.refreshPrices();
  expect(await read("rates")).toHaveLength(1);
  expect(await read("prices")).toEqual([]);

  for (const day of ["2026-12-08", "2026-12-10", "2026-12-11", "2026-12-12"]) {
    replies[`GET api.frankfurter.dev/v1/${day}..`] = FRANKFURTER;
  }
  engine.rerun("rates");
  engine.rerun("rates");
  expect((await readStatus(engine)).rates.busy).toBe(true);
  await finished("rates", 2);
  await vi.waitFor(() => expect(engine.requested).toEqual([]));
  expect(await read("rates")).toHaveLength(2);
});

test("只重试没有取到价格的资产", async () => {
  const { db, start, finished, readStatus } = await setup();
  const later = new Date(Date.now() + 3_600_000);
  const stock = { kind: "stock", market: "US", currency: "USD", nextPriceAt: later } as const;
  await db.insert(instruments).values([
    { ...stock, symbol: "AAPL", name: "苹果", priceError: "连不上。", priceFailedSince: later },
    { ...stock, symbol: "TSLA", name: "特斯拉", priceError: "连不上。", priceFailedSince: later },
    { ...stock, symbol: "MSFT", name: "微软" },
  ]);
  const engine = await start();
  expect((await readStatus(engine)).prices).toMatchObject({
    count: 3 + benchmarkRefs.length,
    nextAt: later.toISOString(),
    failing: [{ message: "连不上。", names: ["AAPL", "TSLA"], since: later.toISOString() }],
  });
  engine.rerun("prices", { onlyFailed: true });
  const [run] = await finished("prices", 1);
  expect(run).toMatchObject({ outcome: "failure", done: 0, failed: 2 });
  expect(run!.error).toMatch(/^(AAPL、TSLA|TSLA、AAPL)：/);
});

test("上一个进程没有做完的，启动时标为中断", async () => {
  const { db, id, start, read } = await setup();
  await db.insert(jobRuns).values({ kind: "backfill", accountId: id, startedAt: new Date() });
  await start();
  expect(await read("backfill")).toMatchObject([
    { outcome: "interrupted", finishedAt: expect.any(Date) },
  ]);
});

test("停止时抛出的错误记为中断，一部分成功的单独区分", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const db = await createTestDb();
  const stopping = new AbortController();
  const run = { kind: "prices", signal: stopping.signal } as const;
  const message = "连不上。";
  await trackRun(db, run, async () => ({
    done: 3,
    problems: [
      { subject: "A", message },
      { subject: "B", message: "没有数据。" },
      { subject: "C", message },
    ],
  }));
  await expect(trackRun(db, run, () => Promise.reject(new Error("密钥 abc")))).rejects.toThrow();
  stopping.abort();
  await expect(trackRun(db, run, () => Promise.reject(new Error("停止")))).rejects.toThrow();
  const query = { page: 1, pageSize: 2 };
  const all = await db.transaction((tx) => listRuns(tx, { ...query, onlyFailed: true, page: 9 }));
  expect(all).toMatchObject({
    count: 2,
    page: 1,
    runs: [
      // 没有归类的错误可能带有凭证，不展示原文。
      { outcome: "failure", error: "更新时出现意外错误，稍后会重试。" },
      { outcome: "partial", done: 3, failed: 3, error: "A、C：连不上。\nB：没有数据。" },
    ],
  });
  const first = await db.transaction((tx) => listRuns(tx, { ...query, onlyFailed: false }));
  expect(first).toMatchObject({
    count: 3,
    pageCount: 2,
    runs: [{ outcome: "interrupted", error: null }, { outcome: "failure" }],
  });
});

test("运行记录保留 14 天", async () => {
  const db = await createTestDb();
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3_600_000);
  await db.insert(jobRuns).values([
    { kind: "rates", startedAt: daysAgo(15) },
    { kind: "rates", startedAt: daysAgo(13) },
  ]);
  await pruneRuns(db);
  expect(await db.$count(jobRuns)).toBe(1);
});

test("平台限流时不能提前重试补历史", async () => {
  const { db, id } = await setup();
  const later = new Date(Date.now() + 3_600_000);
  await db
    .insert(backfills)
    .values({ accountId: id, since: "2026-01-01", retryAt: later, blockedUntil: later });
  expect(await retryBackfill(db, id)).toEqual(later);
  await db.update(backfills).set({ blockedUntil: null });
  expect(await retryBackfill(db, id)).toBeUndefined();
  expect((await db.select().from(backfills))[0]!.retryAt).toBeNull();
});
