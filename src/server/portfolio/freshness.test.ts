import { expect, test } from "vite-plus/test";
import { accounts, instruments, jobRuns } from "../db/schema";
import { getProvider } from "../providers/registry";
import { createMemoryProvider } from "../providers/testing";
import { getFreshness } from "./freshness";
import { at, createPortfolio } from "./testing";

test("列出数据过期的账户，手动录入和停用的不算", async () => {
  const now = at("2026-12-10", "20:00");
  const { db } = await createPortfolio("2026-12-10");
  // 这个平台每小时更新一次。
  const { provider } = createMemoryProvider();
  const recent = at("2026-12-10", "18:01");
  const old = at("2026-12-10", "17:59");
  await db.insert(accounts).values([
    { name: "正常", providerId: "memory", lastSuccessAt: recent },
    { name: "凭证失效", providerId: "memory", lastSuccessAt: recent, status: "reauth_required" },
    { name: "停用", providerId: "memory", lastSuccessAt: old, status: "disabled" },
    { name: "出错", providerId: "memory", lastSuccessAt: recent, lastError: "网络错误" },
    { name: "停了", providerId: "memory", lastSuccessAt: old },
    { name: "每天更新", providerId: "memory", lastSuccessAt: old, schedule: "daily" },
    { name: "只手动更新", providerId: "memory", lastSuccessAt: old, schedule: "manual" },
    { name: "手动录入", providerId: "manual", lastSuccessAt: old },
  ]);
  expect(await db.transaction((tx) => getFreshness(tx, () => provider, now))).toEqual({
    updatedAt: recent.toISOString(),
    stale: [
      { name: "凭证失效", problem: "需要重新连接" },
      { name: "出错", problem: "更新失败" },
      { name: "停了", problem: "很久没有更新" },
    ],
    stuckPrices: 0,
    stuckRates: false,
  });
});

test("价格和汇率失败很久以后才提醒，恢复后不再提醒", async () => {
  const now = at("2026-12-10", "20:00");
  const { db } = await createPortfolio("2026-12-10");
  const read = async () => {
    const freshness = await db.transaction((tx) => getFreshness(tx, getProvider, now));
    return [freshness.stuckPrices, freshness.stuckRates];
  };
  const stock = { kind: "stock", market: "US", currency: "USD" } as const;
  await db.insert(instruments).values([
    { ...stock, symbol: "OLD", name: "很久", priceFailedSince: at("2026-12-10", "16:00") },
    { ...stock, symbol: "NEW", name: "刚刚", priceFailedSince: at("2026-12-10", "19:00") },
    // 已经清仓，不会再取价格。
    {
      ...stock,
      symbol: "SOLD",
      name: "清仓",
      pricesSince: "2026-12-01",
      priceFailedSince: at("2026-12-01", "16:00"),
    },
  ]);
  const run = (time: string, outcome: "success" | "partial" | "failure") => {
    const moment = at("2026-12-10", time);
    return { kind: "rates" as const, startedAt: moment, finishedAt: moment, outcome };
  };
  await db.insert(jobRuns).values([run("10:00", "failure"), run("16:00", "success")]);
  expect(await read()).toEqual([1, false]);
  await db.insert(jobRuns).values([run("16:30", "partial"), run("19:50", "failure")]);
  expect(await read()).toEqual([1, true]);
  await db.insert(jobRuns).values(run("19:55", "success"));
  expect(await read()).toEqual([1, false]);
});
