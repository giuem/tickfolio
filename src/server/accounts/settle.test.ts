import { randomBytes } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { expect, test, vi } from "vite-plus/test";
import { dailyValues, fxRates, instruments, prices } from "../db/schema";
import { createTestDb } from "../db/testing";
import { recomputeStale } from "../portfolio/recompute";
import { createMemoryProvider, replay } from "../providers/testing";
import { connectAccount, syncAccount, type SyncDeps } from "./sync";

const at = (time: string) => new Date(`${time}:00+08:00`);

/** 12 月 8 日接入，持有 1.5 BTC，价格一直是 100 美元。 */
async function setup() {
  vi.useFakeTimers({ now: at("2026-12-08T12:00"), toFake: ["Date"] });
  const { provider, state } = createMemoryProvider();
  const db = await createTestDb();
  const deps: SyncDeps = {
    db,
    key: randomBytes(32),
    fetch: replay({}).fetch,
    findProvider: () => provider,
  };
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  const [bitcoin] = await db.select().from(instruments);
  await db.insert(prices).values({
    instrumentId: bitcoin!.id,
    date: "2026-12-08",
    price: "100",
    currency: "USD",
    source: "test",
    asOf: at("2026-12-08T08:00"),
  });
  await db.insert(fxRates).values([
    { date: "2026-12-08", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-12-08", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  /** 每天一项：资产、净入金、收益。只靠后台定时补算，不依赖同步之后的步骤有没有执行完。 */
  const days = async () => {
    await recomputeStale(deps);
    const total = (column: AnyPgColumn) => sql<string>`trim_scale(sum(${column}))`;
    const rows = await db
      .select({
        day: dailyValues.date,
        value: total(dailyValues.value),
        netFlow: total(dailyValues.netFlow),
        gain: total(dailyValues.gain),
      })
      .from(dailyValues)
      .where(and(eq(dailyValues.accountId, id), eq(dailyValues.currency, "USD")))
      .groupBy(dailyValues.date)
      .orderBy(asc(dailyValues.date));
    return rows.map(({ day, value, netFlow, gain }) => [day, value, netFlow, gain].join(" "));
  };
  return { deps, id, state, days };
}

test("昨晚提交、今天才出现在记录里的提现，不会给昨天留下假亏损", async () => {
  const { deps, id, state, days } = await setup();
  expect(await days()).toEqual(["2026-12-08 150 150 0"]);

  // 币已经转走，平台还没有记录这笔提现。
  vi.setSystemTime(at("2026-12-09T23:00"));
  state.balances = { BTC: "0.5" };
  await syncAccount(deps, id);
  expect((await days())[1]).toBe("2026-12-09 50 0 -100");

  vi.setSystemTime(at("2026-12-10T10:00"));
  state.flows = [{ id: "withdrawal", at: at("2026-12-09T22:50"), amount: "-1" }];
  await syncAccount(deps, id);
  expect(await days()).toEqual([
    "2026-12-08 150 150 0",
    "2026-12-09 50 -100 0",
    "2026-12-10 50 0 0",
  ]);
});

test("同步后还没算完就中断，下一轮会从接入那天补上", async () => {
  const { deps, id, state, days } = await setup();
  vi.setSystemTime(at("2026-12-09T12:00"));
  state.balances = { BTC: "2" };
  await syncAccount(deps, id);
  expect(await days()).toEqual(["2026-12-08 150 150 0", "2026-12-09 200 0 50"]);
});
