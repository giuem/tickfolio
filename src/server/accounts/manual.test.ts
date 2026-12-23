import { and, asc, eq } from "drizzle-orm";
import { expect, test, vi } from "vite-plus/test";
import { dailyValues, fxRates, instruments, prices, snapshots, splits } from "../db/schema";
import { createTestDb } from "../db/testing";
import { Decimal } from "../decimal";
import { manual } from "../providers/manual";
import type { InstrumentRef } from "../providers/types";
import { createManualAccount, listManualHoldings, saveManualEntry } from "./manual";

const moutai: InstrumentRef = {
  kind: "stock",
  market: "CN",
  symbol: "600519",
  name: "贵州茅台",
  currency: "CNY",
};
const apple: InstrumentRef = {
  kind: "stock",
  market: "US",
  symbol: "AAPL",
  name: "苹果",
  currency: "USD",
};
const gold: InstrumentRef = { kind: "other", symbol: "金条", name: "金条", currency: "CNY" };

const at = (day: string, time = "12:00") => new Date(`${day}T${time}:00+08:00`);

/** 默认今天是 12 月 10 日，1 美元 = 7 元。茅台每天涨 1 元，苹果一直是 100 美元。 */
async function setup() {
  vi.useFakeTimers({ now: at("2026-12-10"), toFake: ["Date"] });
  const db = await createTestDb();
  await db.insert(fxRates).values([
    { date: "2026-11-01", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-11-01", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  const listed = await db.insert(instruments).values([moutai, apple]).returning();
  const idOf = (ref: InstrumentRef) => listed.find((row) => row.symbol === ref.symbol)!.id;
  for (let day = 1; day <= 10; day += 1) {
    const date = `2026-12-${String(day).padStart(2, "0")}`;
    const shared = { date, source: "test", asOf: at(date, "05:00") };
    await db.insert(prices).values([
      { ...shared, instrumentId: idOf(moutai), price: String(1000 + day), currency: "CNY" },
      { ...shared, instrumentId: idOf(apple), price: "100", currency: "USD" },
    ]);
  }
  const deps = { db, findProvider: () => manual };
  async function open() {
    const accountId = await createManualAccount(db, "手动录入");
    const enter = (instrument: InstrumentRef, day: string, quantity: string, price?: string) =>
      saveManualEntry(deps, accountId, {
        instrument,
        day: `2026-12-${day}`,
        holding: { quantity: new Decimal(quantity) },
        price: price === undefined ? undefined : new Decimal(price),
      });
    const enterAmount = (instrument: InstrumentRef, day: string, amount: string) =>
      saveManualEntry(deps, accountId, {
        instrument,
        day: `2026-12-${day}`,
        holding: { amount: new Decimal(amount), currency: instrument.currency },
      });
    /** 每天一项：“日 资产 净入金 收益”，只列出有变化或有持仓的日子。 */
    const days = async (instrument?: InstrumentRef) => {
      const rows = await db
        .select()
        .from(dailyValues)
        .innerJoin(instruments, eq(instruments.id, dailyValues.instrumentId))
        .where(and(eq(dailyValues.accountId, accountId), eq(dailyValues.currency, "CNY")))
        .orderBy(asc(dailyValues.date));
      return rows
        .filter((row) => !instrument || row.instruments.symbol === instrument.symbol)
        .map(({ daily_values: { date, value, netFlow, gain } }) =>
          [date.slice(-2), value, netFlow, gain].join(" "),
        );
    };
    const holdings = async () =>
      (await listManualHoldings(db, accountId)).map(({ instrument, quantity, amount, value }) =>
        [instrument.name, quantity ?? amount, value?.CNY].join(" "),
      );
    return { accountId, enter, enterAmount, days, holdings };
  }
  return { db, deps, open, idOf };
}

test("录入后金额随价格变化，修改数量不影响以前的日子", async () => {
  const { db, open } = await setup();
  const account = await open();
  await account.enter(moutai, "07", "1");
  await account.enter(moutai, "10", "3");
  expect(await account.days()).toEqual([
    "07 1007 1007 0",
    "08 1008 0 1",
    "09 1009 0 1",
    "10 3030 2020 1",
  ]);
  expect(await account.holdings()).toEqual(["贵州茅台 3 3030"]);
  expect(await db.select().from(snapshots)).toHaveLength(2);
});

test("补录以前的变化时，后面记过别的资产的日子也跟着改", async () => {
  const { open } = await setup();
  const account = await open();
  await account.enter(moutai, "05", "1");
  await account.enter(apple, "08", "1");
  await account.enter(moutai, "10", "5");
  await account.enter(moutai, "07", "2");
  // 7 日起是 2 股，8 日记苹果时也应该是 2 股，直到 10 日另外改成 5 股。
  expect(await account.days(moutai)).toEqual([
    "05 1005 1005 0",
    "06 1006 0 1",
    "07 2014 1007 1",
    "08 2016 0 2",
    "09 2018 0 2",
    "10 5050 3030 2",
  ]);
  expect(await account.days(apple)).toEqual(["08 700 700 0", "09 700 0 0", "10 700 0 0"]);
});

test("补录到第一次录入之前，从补录那天开始算", async () => {
  const { open } = await setup();
  const account = await open();
  await account.enter(moutai, "10", "1");
  await account.enter(apple, "08", "1");
  expect(await account.days(moutai)).toEqual(["10 1010 1010 0"]);
  expect(await account.days(apple)).toEqual(["08 700 700 0", "09 700 0 0", "10 700 0 0"]);
  expect(await account.holdings()).toEqual(
    expect.arrayContaining(["贵州茅台 1 1010", "苹果 1 700"]),
  );
});

test("录错的资产在当初那天改成 0，就像没有录过", async () => {
  const { open } = await setup();
  const account = await open();
  await account.enter(apple, "06", "1");
  await account.enter(moutai, "08", "1");
  await account.enter(apple, "06", "0");
  expect(await account.days(apple)).toEqual([]);
  expect(await account.holdings()).toEqual(["贵州茅台 1 1010"]);
});

test("拆股以后再改别的资产，数量按拆股换算，不会变少", async () => {
  const { db, open, idOf } = await setup();
  const account = await open();
  await account.enter(apple, "06", "10");
  await db
    .insert(splits)
    .values({ instrumentId: idOf(apple), effectiveAt: at("2026-12-08", "22:30"), ratio: "4" });
  await account.enter(moutai, "10", "1");
  expect(await account.holdings()).toEqual(
    expect.arrayContaining(["贵州茅台 1 1010", "苹果 40 28000"]),
  );
});

test("只填金额的资产，金额变化算出入金", async () => {
  const { open } = await setup();
  const account = await open();
  await account.enterAmount(gold, "08", "5000");
  await account.enterAmount(gold, "10", "5200");
  expect(await account.days()).toEqual(["08 5000 5000 0", "09 5000 0 0", "10 5200 200 0"]);
  expect(await account.holdings()).toEqual(["金条 5200 5200"]);
});

test("自定义资产用手动填的单价，改价算收益，其他账户也跟着变", async () => {
  const { open } = await setup();
  const [first, second] = [await open(), await open()];
  await first.enter(gold, "08", "10", "900");
  await second.enter(gold, "08", "1", "900");
  await first.enter(gold, "10", "10", "950");
  expect(await first.days()).toEqual(["08 9000 9000 0", "09 9000 0 0", "10 9500 0 500"]);
  expect(await second.days()).toEqual(["08 900 900 0", "09 900 0 0", "10 950 0 50"]);
});
