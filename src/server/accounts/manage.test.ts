import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, test, vi } from "vite-plus/test";
import { accounts, cashFlows, dailyValues, fxRates, prices, snapshots } from "../db/schema";
import { createTestDb } from "../db/testing";
import { recomputeStale } from "../portfolio/recompute";
import { createMemoryProvider, replay } from "../providers/testing";
import { deleteAccount, listAccounts, setEnabled, updateSettings } from "./manage";
import { connectAccount, type SyncDeps } from "./sync";

const HOUR = 3_600_000;
const NOON = new Date("2026-12-10T12:00:00+08:00");

/** 内存平台持有 1.5 BTC，价格 100 美元，默认每小时更新，最短间隔 1 分钟。 */
async function setup() {
  vi.useFakeTimers({ now: NOON, toFake: ["Date"] });
  const { provider } = createMemoryProvider();
  const db = await createTestDb();
  const deps: SyncDeps = {
    db,
    key: randomBytes(32),
    fetch: replay({}).fetch,
    findProvider: () => provider,
  };
  await db.insert(fxRates).values([
    { date: "2026-12-01", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-12-01", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  const connect = (name: string) =>
    connectAccount(deps, provider, { name }, { apiKey: "good-key" });
  const read = async (id: number) =>
    (await db.select().from(accounts).where(eq(accounts.id, id)))[0]!;
  const setPrice = async (instrumentId: number) =>
    db.insert(prices).values({
      instrumentId,
      date: "2026-12-01",
      price: "100",
      currency: "USD",
      source: "test",
      asOf: new Date("2026-12-01T00:00:00Z"),
    });
  return { db, deps, connect, read, setPrice };
}

test("列出金额、历史和状态，不带出凭证", async () => {
  const { deps, connect, setPrice } = await setup();
  const id = await connect("主账户");
  await setPrice(1);
  expect(await listAccounts(deps, "CNY")).toMatchObject([{ settling: true }]);
  await recomputeStale(deps);
  const [account] = await listAccounts(deps, "CNY");
  expect(account).toMatchObject({
    id,
    settling: false,
    interval: HOUR,
    history: { since: "2026-12-10", snapshots: 1, cashFlows: 1 },
  });
  expect(account!.value.toString()).toBe("1050");
  expect(account).not.toHaveProperty("credentials");

  // 过了零点还没有补算时，沿用昨天的金额，不显示成 0。
  vi.setSystemTime(new Date(NOON.getTime() + 12 * HOUR + 1_000));
  const [later] = await listAccounts(deps, "CNY");
  expect(later).toMatchObject({ settling: true });
  expect(later!.value.toString()).toBe("1050");
});

test("以前重复添加的账户，两边都提醒", async () => {
  const { db, deps, connect } = await setup();
  const [first, second, other] = [await connect("甲"), await connect("乙"), await connect("丙")];
  const setIds = (id: number, platformIds: string[]) =>
    db.update(accounts).set({ platformIds }).where(eq(accounts.id, id));
  await setIds(first, ["1001"]);
  await setIds(second, ["1001", "1002"]);
  const listed = await listAccounts(deps, "CNY");
  const warningsOf = (id: number) => listed.find((account) => account.id === id)!.warnings;
  expect(warningsOf(first)).toEqual(["和“乙”是同一个账户，资产重复计算了，请删除其中一个。"]);
  expect(warningsOf(second)).toEqual(["和“甲”是同一个账户，资产重复计算了，请删除其中一个。"]);
  expect(warningsOf(other)).toEqual([]);
});

test("改频率后，从上次更新开始按新的间隔安排", async () => {
  const { deps, connect, read } = await setup();
  const id = await connect("主账户");
  vi.setSystemTime(new Date(NOON.getTime() + HOUR / 2));
  await updateSettings(deps, id, { name: "新名字", schedule: "daily", recordCashFlows: true });
  expect(await read(id)).toMatchObject({
    name: "新名字",
    schedule: "daily",
    nextSyncAt: new Date(NOON.getTime() + 24 * HOUR),
  });
  await updateSettings(deps, id, { name: "新名字", schedule: "manual", recordCashFlows: true });
  expect((await read(id)).nextSyncAt).toBeNull();
});

test("改了要不要记录出入金时，从头重算，只改名字时不用", async () => {
  const { deps, connect, read, setPrice } = await setup();
  const id = await connect("主账户");
  await setPrice(1);
  await recomputeStale(deps);
  const settings = { name: "新名字", schedule: "default" as const };
  await updateSettings(deps, id, { ...settings, recordCashFlows: true });
  expect(await listAccounts(deps, "CNY")).toMatchObject([{ settling: false }]);
  await updateSettings(deps, id, { ...settings, recordCashFlows: false });
  expect(await read(id)).toMatchObject({ recordCashFlows: false });
  // 重算完成之前，仍显示原来的金额。
  const [stale] = await listAccounts(deps, "CNY");
  expect(stale).toMatchObject({ settling: true });
  expect(stale!.value.toString()).toBe("1050");
  await recomputeStale(deps);
  expect(await listAccounts(deps, "CNY")).toMatchObject([{ settling: false }]);
});

test("停用后不再安排更新，改频率也不会恢复，启用后马上更新", async () => {
  const { deps, connect, read } = await setup();
  const id = await connect("主账户");
  await setEnabled(deps, id, false);
  await updateSettings(deps, id, { name: "主账户", schedule: "daily", recordCashFlows: true });
  expect(await read(id)).toMatchObject({ status: "disabled", nextSyncAt: null });
  await setEnabled(deps, id, true);
  expect(await read(id)).toMatchObject({ status: "active", nextSyncAt: new Date() });
});

test("删除账户时连同历史一起删除，不影响其他账户", async () => {
  const { db, deps, connect, setPrice } = await setup();
  const [first, second] = [await connect("甲"), await connect("乙")];
  await setPrice(1);
  await recomputeStale(deps);
  await deleteAccount(db, first);
  for (const table of [snapshots, cashFlows, dailyValues]) {
    const owners = await db.selectDistinct({ id: table.accountId }).from(table);
    expect(owners).toEqual([{ id: second }]);
  }
});
