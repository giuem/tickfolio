import { eq } from "drizzle-orm";
import { expect, test, vi } from "vite-plus/test";
import { writeSnapshot } from "../accounts/snapshots";
import type { Database } from "../db/client";
import { accounts, fxRates, instruments, prices, splits } from "../db/schema";
import { createTestDb } from "../db/testing";
import { Decimal } from "../decimal";
import { replay, type Replies } from "../providers/testing";
import type { ProviderPosition } from "../providers/types";
import { refreshDuePrices, refreshFxRates } from "./refresh";

const NOW = new Date("2026-12-24T00:30:00Z");
const YAHOO = "GET query1.finance.yahoo.com/v8/finance/chart/600519.SS";
const EASTMONEY = "GET push2his.eastmoney.com/api/qt/stock/kline/get";

const yahooReply = (closes: number[], splitEvents = {}) => ({
  chart: {
    result: [
      {
        meta: { currency: "CNY" },
        // 12 月 21、22、23 日开盘。
        timestamp: [1797816600, 1797903000, 1797989400].slice(-closes.length),
        events: { splits: splitEvents },
        indicators: { quote: [{ close: closes }] },
      },
    ],
  },
});
const eastmoneyReply = { data: { klines: ["2026-12-22,1530.00", "2026-12-23,1535.84"] } };

const maotai = {
  kind: "stock",
  market: "CN",
  symbol: "600519",
  name: "贵州茅台",
  currency: "CNY",
} as const;

async function setup(position: Partial<{ price: Decimal }> = {}, instrument = maotai) {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const db = await createTestDb();
  const [account] = await db
    .insert(accounts)
    .values({ providerId: "manual", name: "测试" })
    .returning();
  const hold = (takenAt: Date, positions: ProviderPosition[]) =>
    db.transaction((tx) =>
      writeSnapshot(tx, { accountId: account!.id, takenAt, source: "manual", positions }),
    );
  await hold(new Date("2026-12-22T04:00:00Z"), [
    { instrument, quantity: new Decimal(10), ...position },
  ]);
  const refresh = (replies: Replies) => refreshDuePrices({ db, fetch: replay(replies).fetch });
  const makeDue = () => db.update(instruments).set({ nextPriceAt: null });
  return { db, hold, refresh, makeDue };
}

const readCloses = async (db: Database) =>
  Object.fromEntries(
    (await db.select().from(prices).where(eq(prices.isLatest, false))).map((row) => [
      row.date,
      `${row.price} ${row.source}`,
    ]),
  );
const readLatest = async (db: Database) =>
  (await db.select().from(prices).where(eq(prices.isLatest, true)))[0];

test("主源失败时自动用备用源，恢复后换回主源", async () => {
  const { db, refresh, makeDue } = await setup();
  await refresh({ [YAHOO]: { status: 503, body: "" }, [EASTMONEY]: eastmoneyReply });
  expect(await readCloses(db)).toEqual({
    "2026-12-22": "1530 eastmoney",
    "2026-12-23": "1535.84 eastmoney",
  });
  await makeDue();
  const changes = await refresh({ [YAHOO]: yahooReply([1500.93, 1530, 1535.9]) });
  expect(await readCloses(db)).toEqual({
    "2026-12-21": "1500.93 yahoo",
    "2026-12-22": "1530 eastmoney",
    "2026-12-23": "1535.9 yahoo",
  });
  expect([...changes.values()]).toEqual(["2026-12-21"]);
});

test("所有源都失败时沿用旧价格，过几分钟再试", async () => {
  const { db, refresh, makeDue } = await setup();
  await refresh({ [YAHOO]: yahooReply([1530]) });
  const before = await readLatest(db);
  await makeDue();
  expect(await refresh({})).toEqual(new Map());
  expect(await readLatest(db)).toEqual(before);
  const [instrument] = await db.select().from(instruments);
  expect(instrument!.nextPriceAt).toEqual(new Date(NOW.getTime() + 5 * 60_000));
});

test("没到时间不重复取，也不取已经不持有的资产", async () => {
  const { hold, refresh, makeDue } = await setup();
  const replies = { [YAHOO]: yahooReply([1530]) };
  expect((await refresh(replies)).size).toBe(1);
  expect((await refresh(replies)).size).toBe(0);
  await makeDue();
  await hold(new Date("2026-12-23T04:00:00Z"), []);
  expect((await refresh({ [YAHOO]: yahooReply([1600]) })).size).toBe(0);
});

test("补录更早的持仓后，补取更早的价格", async () => {
  const { db, hold, makeDue } = await setup();
  const requestedFrom = async () => {
    const { fetch, requests } = replay({ [YAHOO]: yahooReply([1530]) });
    await makeDue();
    await refreshDuePrices({ db, fetch });
    const seconds = Number(requests[0]!.url.searchParams.get("period1"));
    return new Date(seconds * 1000 + 8 * 3_600_000).toISOString().slice(0, 10);
  };
  expect(await requestedFrom()).toBe("2026-12-08");
  expect(await requestedFrom()).toBe("2026-12-17");
  await hold(new Date("2026-06-15T04:00:00Z"), [{ instrument: maotai, quantity: new Decimal(5) }]);
  expect(await requestedFrom()).toBe("2026-06-01");
  expect(await requestedFrom()).toBe("2026-12-17");
});

test("补录一个后来已经清仓的资产，历史价格也会取到，失败后接着重试", async () => {
  const { db, hold, refresh, makeDue } = await setup();
  await hold(new Date("2026-12-23T04:00:00Z"), []);
  expect((await refresh({})).size).toBe(0);
  await makeDue();
  expect((await refresh({ [YAHOO]: yahooReply([1530]) })).size).toBe(1);
  expect(Object.keys(await readCloses(db))).toEqual(["2026-12-23"]);
});

test("手动填的价格不被覆盖", async () => {
  const { db, refresh } = await setup();
  const [instrument] = await db.select().from(instruments);
  await db.insert(prices).values({
    instrumentId: instrument!.id,
    date: "2026-12-22",
    price: "1",
    currency: "CNY",
    source: "manual",
    asOf: NOW,
  });
  await refresh({ [YAHOO]: yahooReply([1530, 1535.84]) });
  expect(await readCloses(db)).toEqual({ "2026-12-22": "1 manual", "2026-12-23": "1535.84 yahoo" });
});

test("价格没有变化时不报告变化，新的拆股会报告", async () => {
  const { db, refresh, makeDue } = await setup();
  await refresh({ [YAHOO]: yahooReply([1530, 1535.84]) });
  await makeDue();
  const again = await refresh({ [YAHOO]: yahooReply([1530, 1535.84]) });
  expect(again.size).toBe(0);
  await makeDue();
  const split = { "1797989400": { date: 1797989400, numerator: 2, denominator: 1 } };
  await refresh({ [YAHOO]: yahooReply([765, 767.92], split) });
  expect(await db.select().from(splits)).toMatchObject([{ ratio: "2" }]);
  expect((await readCloses(db))["2026-12-22"]).toBe("1530 yahoo");
});

test("平台报价用于没有行情源的资产，不覆盖行情源", async () => {
  const option = { ...maotai, kind: "option", market: "US", symbol: "AAPL 270115C300" } as const;
  const unlisted = await setup({ price: new Decimal("12.5") }, option as never);
  expect(await readLatest(unlisted.db)).toMatchObject({ price: "12.5", source: "platform" });
  expect(await readCloses(unlisted.db)).toEqual({ "2026-12-22": "12.5 platform" });
  expect((await unlisted.refresh({})).size).toBe(0);

  const listed = await setup();
  await listed.refresh({ [YAHOO]: yahooReply([1530, 1535.84]) });
  const quote = [{ instrument: maotai, quantity: new Decimal(1), price: new Decimal(1) }];
  await listed.hold(NOW, quote);
  expect(await readLatest(listed.db)).toMatchObject({ price: "1535.84", source: "yahoo" });
  await listed.hold(new Date(NOW.getTime() + 5 * 24 * 3_600_000), quote);
  expect(await readLatest(listed.db)).toMatchObject({ price: "1", source: "platform" });
});

test("汇率的两组来源互不影响，USDT 按市场价换算", async () => {
  const { db } = await setup();
  const kraken = {
    error: [],
    result: { USDTZUSD: [[1797984000, "1", "1", "1", "0.99874", "1", "1", 1]], last: 1797984000 },
  };
  const partial = await refreshFxRates({
    db,
    fetch: replay({ "GET api.kraken.com/0/public/OHLC": kraken }).fetch,
  });
  expect(partial).toEqual({ changedFrom: "2026-12-23", complete: false });
  expect(await db.select().from(fxRates)).toMatchObject([
    { date: "2026-12-23", currency: "USDT", perUsd: "1.001261589603" },
  ]);
  const complete = await refreshFxRates({
    db,
    fetch: replay({
      "GET api.kraken.com/0/public/OHLC": { status: 500, body: "" },
      "GET api.exchange.coinbase.com/products/USDT-USD/candles": [
        [1797984000, 0.9985, 0.999, 0.9989, 0.99877, 123.4],
      ],
      "GET api.frankfurter.dev/v1/2026-12-08..": {
        base: "USD",
        rates: { "2026-12-22": { CNY: 6.7065, HKD: 7.8343 } },
      },
    }).fetch,
  });
  expect(complete).toEqual({ changedFrom: "2026-12-22", complete: true });
  const rows = await db.select().from(fxRates);
  expect(rows.map((row) => `${row.date} ${row.currency} ${row.perUsd}`).toSorted()).toEqual([
    "2026-12-22 CNY 6.7065",
    "2026-12-22 HKD 7.8343",
    "2026-12-23 USDT 1.001231514763",
  ]);
});
