import { eq, sql } from "drizzle-orm";
import { expect, test, vi } from "vite-plus/test";
import { saveManualEntry } from "../accounts/manual";
import { writeSnapshot } from "../accounts/snapshots";
import { addDays, eachDay } from "../calendar";
import type { Database } from "../db/client";
import {
  accounts,
  contributions,
  dailyValues,
  fxRates,
  instruments,
  prices,
  splits,
} from "../db/schema";
import { createTestDb } from "../db/testing";
import { Decimal } from "../decimal";
import { recomputeStale } from "../portfolio/recompute";
import { manual } from "../providers/manual";
import { replay, type Replies } from "../providers/testing";
import type { ProviderPosition } from "../providers/types";
import { ensureBenchmarks, listDuePrices, refreshDuePrices, refreshFxRates } from "./refresh";

const NOW = new Date("2026-12-24T00:30:00Z");
const TODAY = "2026-12-24";
/** 没有更早的价格时，从头开始重算。 */
const BEGINNING = "1970-01-01";
const YAHOO = "GET query1.finance.yahoo.com/v8/finance/chart/600519.SS";
const EASTMONEY = "GET push2his.eastmoney.com/api/qt/stock/kline/get";

const yahooReply = (closes: (number | null)[], splitEvents = {}) => ({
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
  /** 返回账户因此要从哪天开始重算，没有变化时是 undefined。 */
  const refresh = async (replies: Replies) => {
    await db.update(accounts).set({ computedThrough: TODAY });
    await refreshDuePrices({ db, fetch: replay(replies).fetch });
    const [{ computedThrough } = { computedThrough: null }] = await db.select().from(accounts);
    return computedThrough === TODAY ? undefined : addDays(computedThrough!, 1);
  };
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
  expect(await refresh({ [YAHOO]: yahooReply([1530, 1535.9]) })).toBe("2026-12-23");
  expect(await readCloses(db)).toEqual({
    "2026-12-22": "1530 eastmoney",
    "2026-12-23": "1535.9 yahoo",
  });
});

test("主源缺少某天的收盘价时，只用备用源补那一天", async () => {
  const { db, refresh, makeDue } = await setup();
  const partial = yahooReply([1500.93, null, 1535.9]);
  const pricesSince = async () => (await db.select().from(instruments))[0]!.pricesSince;

  // 备用源也失败时，主源的价格照常保存，下次还从头取。
  await refresh({ [YAHOO]: partial, [EASTMONEY]: { status: 503, body: "" } });
  const primary = { "2026-12-21": "1500.93 yahoo", "2026-12-23": "1535.9 yahoo" };
  expect(await readCloses(db)).toEqual(primary);
  expect(await pricesSince()).toBeNull();

  await makeDue();
  expect(await refresh({ [YAHOO]: partial, [EASTMONEY]: eastmoneyReply })).toBe("2026-12-22");
  const complete = { ...primary, "2026-12-22": "1530 eastmoney" };
  expect(await readCloses(db)).toEqual(complete);
  expect(await readLatest(db)).toMatchObject({ price: "1535.9", source: "yahoo" });
  expect(await pricesSince()).toBe("2026-12-08");

  // 已经补上的不再请求备用源。
  await makeDue();
  const { fetch, requests } = replay({ [YAHOO]: partial });
  await refreshDuePrices({ db, fetch });
  expect(requests).toHaveLength(1);
  expect(await readCloses(db)).toEqual(complete);
});

test("所有源都失败时沿用旧价格，过几分钟再试", async () => {
  const { db, refresh, makeDue } = await setup();
  await refresh({ [YAHOO]: yahooReply([1530]) });
  const before = await readLatest(db);
  await makeDue();
  expect(await refresh({})).toBeUndefined();
  expect(await readLatest(db)).toEqual(before);
  const [instrument] = await db.select().from(instruments);
  expect(instrument!.nextPriceAt).toEqual(new Date(NOW.getTime() + 5 * 60_000));
});

test("记下取不到价格的原因和开始的时间，取到后清空", async () => {
  const { db, refresh, makeDue } = await setup();
  const read = async () => {
    const [row] = await db.select().from(instruments);
    return { error: row!.priceError, since: row!.priceFailedSince };
  };
  const unavailable = { status: 503, body: "" };
  await refresh({ [YAHOO]: unavailable, [EASTMONEY]: unavailable });
  const error =
    "query1.finance.yahoo.com 暂时不可用（503）。push2his.eastmoney.com 暂时不可用（503）。";
  expect(await read()).toEqual({ error, since: NOW });

  vi.setSystemTime(new Date(NOW.getTime() + 3_600_000));
  await makeDue();
  await refresh({ [YAHOO]: unavailable, [EASTMONEY]: unavailable });
  expect(await read()).toEqual({ error, since: NOW });

  await makeDue();
  await refresh({ [YAHOO]: yahooReply([1530]) });
  expect(await read()).toEqual({ error: null, since: null });
});

test("应用停止时没有取完的价格不算失败", async () => {
  const { db } = await setup();
  const signal = AbortSignal.abort();
  await expect(refreshDuePrices({ db, fetch: replay({}).fetch, signal })).rejects.toThrow();
  expect((await db.select().from(instruments))[0]).toMatchObject({
    nextPriceAt: null,
    priceError: null,
  });
});

test("没到时间不重复取，也不取已经不持有的资产", async () => {
  const { hold, refresh, makeDue } = await setup();
  const replies = { [YAHOO]: yahooReply([1530]) };
  expect(await refresh(replies)).toBe(BEGINNING);
  expect(await refresh(replies)).toBeUndefined();
  await makeDue();
  await hold(new Date("2026-12-23T04:00:00Z"), []);
  expect(await refresh({ [YAHOO]: yahooReply([1600]) })).toBeUndefined();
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
  expect(await refresh({})).toBeUndefined();
  await makeDue();
  expect(await refresh({ [YAHOO]: yahooReply([1530]) })).toBe(BEGINNING);
  expect(Object.keys(await readCloses(db))).toEqual(["2026-12-23"]);
});

const NOT_FOUND = {
  [YAHOO]: {
    status: 404,
    body: { chart: { result: null, error: { code: "Not Found", description: "No data found" } } },
  },
  [EASTMONEY]: { data: null },
};

test("已经清仓、每个源都没有行情的资产不再重试，补录更早的持仓后再试一次", async () => {
  const { db, hold, makeDue } = await setup();
  const requests = async () => {
    await makeDue();
    const replayed = replay(NOT_FOUND);
    const result = await refreshDuePrices({ db, fetch: replayed.fetch });
    return { count: replayed.requests.length, problems: result.problems };
  };
  // 清仓前取过一次，失败记录要一起清掉。
  await requests();
  await hold(new Date("2026-12-23T04:00:00Z"), []);
  expect(await requests()).toEqual({ count: 2, problems: [] });
  expect((await db.select().from(instruments))[0]).toMatchObject({
    pricesSince: "2026-12-08",
    priceError: null,
    priceFailedSince: null,
  });
  expect(await requests()).toEqual({ count: 0, problems: [] });

  const [account] = await db.select().from(accounts);
  await saveManualEntry({ db, findProvider: () => manual }, account!.id, {
    instrument: maotai,
    day: "2026-06-15",
    holding: { quantity: new Decimal(5) },
  });
  expect(await requests()).toEqual({ count: 2, problems: [] });
});

test("仍然持有的资产没有行情时照常重试，并说明原因", async () => {
  const { db, refresh } = await setup();
  await refresh(NOT_FOUND);
  expect((await db.select().from(instruments))[0]).toMatchObject({
    pricesSince: null,
    nextPriceAt: new Date(NOW.getTime() + 5 * 60_000),
    priceError: "Yahoo 没有 600519 的行情。东方财富没有 600519 的行情。",
    priceFailedSince: NOW,
  });
});

test("已经清仓的资产，只要有一个源是故障就接着重试", async () => {
  const { db, hold, refresh } = await setup();
  await hold(new Date("2026-12-23T04:00:00Z"), []);
  await refresh({ ...NOT_FOUND, [EASTMONEY]: { status: 503, body: "" } });
  expect((await db.select().from(instruments))[0]).toMatchObject({
    pricesSince: null,
    nextPriceAt: new Date(NOW.getTime() + 5 * 60_000),
    priceFailedSince: NOW,
  });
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

test("价格没有变化时不用重算，有新的拆股时要重算", async () => {
  const { db, refresh, makeDue } = await setup();
  await refresh({ [YAHOO]: yahooReply([1530, 1535.84]) });
  await makeDue();
  expect(await refresh({ [YAHOO]: yahooReply([1530, 1535.84]) })).toBeUndefined();
  await makeDue();
  const split = { "1797989400": { date: 1797989400, numerator: 2, denominator: 1 } };
  await refresh({ [YAHOO]: yahooReply([765, 767.92], split) });
  expect(await db.select().from(splits)).toMatchObject([{ ratio: "2" }]);
  expect((await readCloses(db))["2026-12-22"]).toBe("1530 yahoo");
});

test("重算已经读完旧价格时价格有变化，这次变化不会漏算", async () => {
  const { db, refresh, makeDue } = await setup();
  await refresh({ [YAHOO]: yahooReply([1530, 1535.84]) });
  await db.insert(fxRates).values(
    ["CNY", "HKD"].map((currency) => ({
      date: "2026-12-01",
      currency,
      perUsd: "1",
      source: "test",
    })),
  );
  await makeDue();
  const lockWaits = async (count: number) =>
    vi.waitFor(async () => {
      const { rows } = await db.execute(
        sql`select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      expect(rows).toHaveLength(count);
    }, 3_000);
  const deps = { db, findProvider: () => manual };
  const work: Promise<unknown>[] = [];
  await db.transaction(async (tx) => {
    // 占住同一行，让重算停在读完价格之后、写入结果的时候。
    const [instrument] = await tx.select().from(instruments);
    const [account] = await tx.select().from(accounts);
    await tx.insert(dailyValues).values({
      accountId: account!.id,
      instrumentId: instrument!.id,
      date: "2026-12-23",
      currency: "USD",
      value: "0",
      netFlow: "0",
      gain: "0",
    });
    work.push(recomputeStale(deps));
    await lockWaits(1);
    work.push(refreshDuePrices({ db, fetch: replay({ [YAHOO]: yahooReply([1530, 1600]) }).fetch }));
    await lockWaits(2);
    await tx.delete(dailyValues);
  });
  await Promise.all(work);
  await recomputeStale(deps);
  const rows = await db.select().from(dailyValues).where(eq(dailyValues.date, "2026-12-23"));
  expect(rows.map((row) => row.value)).toEqual(["16000", "16000", "16000"]);
});

test("平台报价用于没有行情源的资产，不覆盖行情源", async () => {
  const option = { ...maotai, kind: "option", market: "US", symbol: "AAPL 270115C300" } as const;
  const unlisted = await setup({ price: new Decimal("12.5") }, option as never);
  expect(await readLatest(unlisted.db)).toMatchObject({ price: "12.5", source: "platform" });
  expect(await readCloses(unlisted.db)).toEqual({ "2026-12-22": "12.5 platform" });
  expect(await unlisted.refresh({})).toBeUndefined();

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
  const staleFrom = async () => {
    const [account] = await db.select().from(accounts);
    return addDays(account!.computedThrough!, 1);
  };
  await db.update(accounts).set({ computedThrough: TODAY });
  const kraken = {
    error: [],
    result: { USDTZUSD: [[1797984000, "1", "1", "1", "0.99874", "1", "1", 1]], last: 1797984000 },
  };
  const partial = await refreshFxRates({
    db,
    fetch: replay({ "GET api.kraken.com/0/public/OHLC": kraken }).fetch,
  });
  expect(partial).toMatchObject({ done: 1, problems: [{ subject: "法币" }] });
  expect(await staleFrom()).toBe("2026-12-23");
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
  expect(complete).toEqual({ done: 2, problems: [] });
  expect(await staleFrom()).toBe("2026-12-22");
  const rows = await db.select().from(fxRates);
  expect(rows.map((row) => `${row.date} ${row.currency} ${row.perUsd}`).toSorted()).toEqual([
    "2026-12-22 CNY 6.7065",
    "2026-12-22 HKD 7.8343",
    "2026-12-23 USDT 1.001231514763",
  ]);
});

test("录入几年前的投入后，把当时起的汇率分批取回来", async () => {
  const { db } = await setup();
  await db
    .insert(contributions)
    .values({ date: "2017-01-20", amount: "1", currency: "CNY", accountId: 1 });
  const codes = Array.from({ length: 30 }, (_, index) => `C${String(index).padStart(2, "0")}`);
  const row = Object.fromEntries([...codes, "CNY", "HKD"].map((code) => [code, 7]));
  // 每 5 天一条就超过了一条语句的参数上限，每天都有的话在 CI 上会超时。
  const days = eachDay("2017-01-06", "2026-12-23").filter((_, index) => index % 5 === 0);
  const rates = Object.fromEntries(days.map((day) => [day, row]));
  expect(days.length * 32 * 4).toBeGreaterThan(65_535);
  await refreshFxRates({
    db,
    fetch: replay({ "GET api.frankfurter.dev/v1/2017-01-06..": { base: "USD", rates } }).fetch,
  });
  expect(await db.$count(fxRates)).toBe(Object.keys(rates).length * 32);
});

test("指数从最早的快照开始取，有了更早的快照时重新取", async () => {
  const { db, hold } = await setup();
  const index = () => db.select().from(instruments).where(eq(instruments.kind, "index"));
  const requestedFrom = async () => {
    await ensureBenchmarks(db);
    const due = (await listDuePrices(db)).filter(({ symbol }) => symbol === "HSI");
    const { fetch, requests } = replay({
      "GET query1.finance.yahoo.com/v8/finance/chart/%5EHSI": yahooReply([22230.68, 22593.49]),
    });
    const { problems } = await refreshDuePrices({ db, fetch }, due);
    expect(problems).toEqual([]);
    const [request] = requests;
    if (!request) return undefined;
    const seconds = Number(request.url.searchParams.get("period1"));
    return new Date(seconds * 1000 + 8 * 3_600_000).toISOString().slice(0, 10);
  };
  expect(await requestedFrom()).toBe("2026-12-08");
  const symbols = (await index()).map(({ symbol }) => symbol);
  expect(symbols.toSorted()).toEqual(["BTC", "CSI300", "HSI", "IXIC", "SPX"]);
  // 已经取过，还没到下一次的时间。
  expect(await requestedFrom()).toBeUndefined();
  await hold(new Date("2026-06-15T04:00:00Z"), []);
  expect(await requestedFrom()).toBe("2026-06-01");
  expect(await requestedFrom()).toBeUndefined();
  expect(await index()).toHaveLength(5);
});

test("还没有账户时不添加指数，指数一直取不到时接着重试", async () => {
  const empty = await createTestDb();
  await ensureBenchmarks(empty);
  expect(await empty.$count(instruments)).toBe(0);

  const { db } = await setup();
  await ensureBenchmarks(db);
  const due = (await listDuePrices(db)).filter(({ symbol }) => symbol === "SPX");
  const { fetch } = replay({
    "GET query1.finance.yahoo.com/v8/finance/chart/%5EGSPC": NOT_FOUND[YAHOO],
    [EASTMONEY]: { data: null },
  });
  expect((await refreshDuePrices({ db, fetch }, due)).problems).toHaveLength(1);
  const [index] = await db.select().from(instruments).where(eq(instruments.symbol, "SPX"));
  expect(index!.nextPriceAt).toEqual(new Date(NOW.getTime() + 5 * 60_000));
});
