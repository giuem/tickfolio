import { expect, test } from "vite-plus/test";
import { replay, type Replies } from "../providers/testing";
import { binance, bitget, gate, okx } from "./crypto";
import { danjuan, eastmoneyFund } from "./funds";
import { eastmoney, yahoo } from "./stocks";
import { nextFundCheck, nextStockCheck } from "./sessions";
import type { Instrument, PriceHistory, PriceSource } from "./types";

const stock = (market: string, symbol: string): Instrument => ({
  kind: "stock",
  market,
  symbol,
  contractAddress: null,
});
const coin = (symbol: string): Instrument => ({ ...stock("", symbol), kind: "crypto" });
const fund = (symbol: string): Instrument => ({ ...stock("CN", symbol), kind: "fund" });

function load(
  source: PriceSource,
  instrument: Instrument,
  options: { from: string; now: string; replies: Replies },
) {
  const { fetch, requests } = replay(options.replies);
  const ctx = { fetch, now: new Date(options.now) };
  return { result: source.load(ctx, instrument, options.from), requests };
}

const closesOf = (history: PriceHistory) =>
  Object.fromEntries(history.closes.map(({ day, price }) => [day, price.toString()]));

// 2024 年 6 月 10 日英伟达 1 拆 10，下面是 Yahoo 和东方财富的真实响应。
const nvda = {
  "GET query1.finance.yahoo.com/v8/finance/chart/NVDA": {
    chart: {
      result: [
        {
          meta: { currency: "USD", symbol: "NVDA" },
          timestamp: [1717680600, 1717767000, 1718026200, 1718112600, 1718199000],
          events: {
            splits: { "1718026200": { date: 1718026200, numerator: 10.0, denominator: 1.0 } },
          },
          indicators: {
            quote: [
              {
                close: [
                  120.99800109863281, 120.88800048828125, 121.79000091552734, 120.91000366210938,
                  125.19999694824219,
                ],
              },
            ],
          },
        },
      ],
      error: null,
    },
  },
  "GET push2his.eastmoney.com/api/qt/stock/kline/get": {
    data: {
      code: "NVDA",
      klines: [
        "2024-06-06,1209.980",
        "2024-06-07,1208.880",
        "2024-06-10,121.790",
        "2024-06-11,120.910",
        "2024-06-12,125.200",
      ],
    },
  },
};

test("美股收盘价还原成拆股前的原始价，并记在北京时间收盘那天", async () => {
  const options = { from: "2024-06-06", now: "2024-06-13T00:00:00Z", replies: nvda };
  const history = await load(yahoo, stock("US", "NVDA"), options).result;
  const expected = {
    "2024-06-07": "1209.98",
    "2024-06-08": "1208.88",
    "2024-06-11": "121.79",
    "2024-06-12": "120.91",
    "2024-06-13": "125.2",
  };
  expect(closesOf(history)).toEqual(expected);
  expect(history.splits).toMatchObject([{ effectiveAt: new Date("2024-06-10T13:30:00Z") }]);
  expect(history.splits![0]!.ratio.toString()).toBe("10");
  expect(history.latest).toMatchObject({ day: "2024-06-13", asOf: new Date("2024-06-12T20:00Z") });

  // 备用源的价格必须和主源一致，切换时才不会出现假涨跌。
  expect(closesOf(await load(eastmoney, stock("US", "NVDA"), options).result)).toEqual(expected);
});

test("盘中的价格只作为最新价，不当作收盘价", async () => {
  const options = { from: "2024-06-06", now: "2024-06-12T15:00:00Z", replies: nvda };
  for (const source of [yahoo, eastmoney]) {
    const history = await load(source, stock("US", "NVDA"), options).result;
    expect(history.closes.at(-1)).toMatchObject({ day: "2024-06-12" });
    expect(history.latest?.price.toString()).toBe("125.2");
    expect(history.latest).toMatchObject({ day: "2024-06-12", asOf: new Date(options.now) });
  }
});

test("Yahoo 还没有给出当天收盘价时，用它的最新价", async () => {
  // 2026 年 12 月 24 日凌晨贵州茅台的真实响应，23 日的收盘价是空的。
  const reply = {
    chart: {
      result: [
        {
          meta: { currency: "CNY", regularMarketPrice: 1535.84, regularMarketTime: 1798009202 },
          timestamp: [1797816600, 1797903000, 1797989400],
          indicators: { quote: [{ close: [1500.9300537109375, 1530.0, null] }] },
        },
      ],
    },
  };
  const replies = { "GET query1.finance.yahoo.com/v8/finance/chart/600519.SS": reply };
  const options = { from: "2026-12-21", now: "2026-12-23T17:26:00Z", replies };
  const history = await load(yahoo, stock("CN", "600519"), options).result;
  expect(closesOf(history)).toEqual({
    "2026-12-21": "1500.93",
    "2026-12-22": "1530",
    "2026-12-23": "1535.84",
  });
  expect(history.latest).toMatchObject({ day: "2026-12-23" });
});

test("Yahoo 缺少某天的收盘价时指出是哪天，盘中的不算", async () => {
  // 2026 年 12 月 25 日凌晨南方 KOSPI（03121）的真实响应，18 日和 21 日没有数据。
  const reply = {
    chart: {
      result: [
        {
          meta: { currency: "HKD", regularMarketPrice: 5.05, regularMarketTime: 1798083759 },
          timestamp: [1797471000, 1797557400, 1797816600, 1797903000, 1797989400, 1798075800],
          indicators: {
            quote: [{ close: [4.926000118255615, null, null, 4.958000183105469, 5.025, null] }],
          },
        },
      ],
    },
  };
  const replies = { "GET query1.finance.yahoo.com/v8/finance/chart/3121.HK": reply };
  const options = { from: "2026-12-17", now: "2026-12-24T16:30:00Z", replies };
  const history = await load(yahoo, stock("HK", "03121"), options).result;
  expect(history.missing).toEqual(["2026-12-18", "2026-12-21"]);
  expect(closesOf(history)).toEqual({
    "2026-12-17": "4.926",
    "2026-12-22": "4.958",
    "2026-12-23": "5.025",
    "2026-12-24": "5.05",
  });

  const trading = { ...options, now: "2026-12-21T03:00:00Z" };
  const running = await load(yahoo, stock("HK", "03121"), trading).result;
  expect(running.missing).toEqual(["2026-12-18"]);
});

test("Yahoo 没有成交量、价格却变了的收盘价不采用", async () => {
  // 2026 年 12 月 25 日凌晨 07709 的真实响应。18 日实际收盘 14.6，这里却是 1.9064。
  const quote = {
    close: [14.710000038146973, 1.9063999652862549, null, 13.640000343322754, 13.800000190734863],
    volume: [130120431, 0, null, 123664991, 63978589],
  };
  const replyWith = (indicators: unknown) => ({
    "GET query1.finance.yahoo.com/v8/finance/chart/7709.HK": {
      chart: {
        result: [
          {
            meta: { currency: "HKD", regularMarketPrice: 13.8, regularMarketTime: 1797998928 },
            timestamp: [1797471000, 1797557400, 1797816600, 1797903000, 1797989400],
            indicators,
          },
        ],
      },
    },
  });
  const options = { from: "2026-12-17", now: "2026-12-23T16:30:00Z" };
  const read = (indicators: unknown) =>
    load(yahoo, stock("HK", "07709"), { ...options, replies: replyWith(indicators) }).result;
  const history = await read({ quote: [quote] });
  expect(history.missing).toEqual(["2026-12-18", "2026-12-21"]);
  expect(closesOf(history)).toEqual({
    "2026-12-17": "14.71",
    "2026-12-22": "13.64",
    "2026-12-23": "13.8",
  });

  // 停牌时价格不变，照常采用。
  const halted = { close: [14.71, 14.71, 14.71, 14.71, 14.71], volume: [130120431, 0, 0, 0, 0] };
  expect((await read({ quote: [halted] })).missing).toEqual([]);
});

test("各市场的代码转换成数据源的写法", async () => {
  const cases = [
    ["HK", "00700", "0700.HK", "116.00700"],
    ["HK", "9988", "9988.HK", "116.09988"],
    ["CN", "600519", "600519.SS", "1.600519"],
    ["CN", "000001", "000001.SZ", "0.000001"],
    ["CN", "159915", "159915.SZ", "0.159915"],
    ["CN", "510300", "510300.SS", "1.510300"],
    ["CN", "920799", "920799.BJ", "0.920799"],
    ["US", "BRK.B", "BRK-B", "105.BRK_B"],
  ] as const;
  for (const [market, symbol, yahooSymbol, secid] of cases) {
    const options = { from: "2026-12-01", now: "2026-12-24T00:00:00Z", replies: {} };
    const first = load(yahoo, stock(market, symbol), options);
    await first.result.catch(() => {});
    expect(first.requests[0]!.url.pathname).toBe(`/v8/finance/chart/${yahooSymbol}`);
    const second = load(eastmoney, stock(market, symbol), options);
    await second.result.catch(() => {});
    expect(second.requests[0]!.url.searchParams.get("secid")).toBe(secid);
  }
});

test("东方财富依次尝试美股的三个交易所", async () => {
  const replies = {
    "GET push2his.eastmoney.com/api/qt/stock/kline/get": { data: null },
    "GET push2his.eastmoney.com/api/qt/stock/kline/get?secid=106.BABA": {
      data: { klines: ["2026-12-22,150.10"] },
    },
  };
  const options = { from: "2026-12-20", now: "2026-12-24T00:00:00Z", replies };
  const history = await load(eastmoney, stock("US", "BABA"), options).result;
  expect(closesOf(history)).toEqual({ "2026-12-23": "150.1" });
  await expect(
    load(eastmoney, stock("US", "NOSUCH"), {
      ...options,
      replies: { "GET push2his.eastmoney.com/api/qt/stock/kline/get": { data: null } },
    }).result,
  ).rejects.toThrow("NOSUCH");
});

test("基金净值，两个源结果一致，没有净值的日期跳过", async () => {
  const replies = {
    "GET danjuanfunds.com/djapi/fund/nav/history/110020": {
      data: {
        items: [
          { date: "2026-12-23", nav: "1.6337", percentage: "-0.64", value: "1.6337" },
          { date: "2026-12-22", nav: "1.6442", percentage: "-0.74", value: "1.6442" },
          { date: "2026-11-30", nav: "1.6000", percentage: "0.1", value: "1.6000" },
        ],
      },
      result_code: 0,
    },
    "GET api.fund.eastmoney.com/f10/lsjz?pageIndex=1": {
      Data: {
        LSJZList: [
          { FSRQ: "2026-12-23", DWJZ: "1.6337" },
          { FSRQ: "2026-12-21", DWJZ: "" },
        ],
      },
      TotalCount: 21,
    },
    "GET api.fund.eastmoney.com/f10/lsjz?pageIndex=2": {
      Data: { LSJZList: [{ FSRQ: "2026-12-22", DWJZ: "1.6442" }] },
      TotalCount: 21,
    },
  };
  const options = { from: "2026-12-01", now: "2026-12-24T00:00:00Z", replies };
  for (const source of [danjuan, eastmoneyFund]) {
    const history = await load(source, fund("110020"), options).result;
    expect(closesOf(history)).toEqual({ "2026-12-22": "1.6442", "2026-12-23": "1.6337" });
    expect(history).toMatchObject({ currency: "CNY", latest: { day: "2026-12-23" } });
  }
});

test("加密货币取北京时间零点的价格，四个源切分方式不同但结果一致", async () => {
  // 北京时间 12 月 22 日零点是 UTC 12 月 21 日 16 点。
  const day21 = Date.UTC(2026, 11, 20, 16);
  const day = 24 * 3_600_000;
  const candle = (index: number, close: string) => [day21 + index * day, "1", "1", "1", close, "9"];
  const eightHours = (hour: number, close: string) => [
    String(day21 / 1000 + hour * 3600),
    "9",
    close,
    "1",
    "1",
    "1",
    "1",
    "true",
  ];
  const replies = {
    "GET data-api.binance.vision/api/v3/klines": [
      candle(0, "46000.10"),
      candle(1, "46677.58"),
      candle(2, "46865.7"),
    ],
    "GET www.okx.com/api/v5/market/history-candles": {
      code: "0",
      data: [candle(2, "46865.7"), candle(1, "46677.58"), candle(0, "46000.10")].map((row) =>
        row.map(String),
      ),
    },
    "GET api.gateio.ws/api/v4/spot/candlesticks": [
      eightHours(0, "1"),
      eightHours(8, "2"),
      eightHours(16, "46000.10"),
      eightHours(24, "3"),
      eightHours(32, "4"),
      eightHours(40, "46677.58"),
      eightHours(48, "46865.7"),
    ],
    "GET api.bitget.com/api/v2/spot/market/candles": {
      code: "00000",
      data: [candle(0, "46000.10"), candle(1, "46677.58"), candle(2, "46865.7")].map((row) =>
        row.map(String),
      ),
    },
  };
  const options = { from: "2026-12-21", now: "2026-12-22T17:00:00Z", replies };
  for (const source of [binance, okx, gate, bitget]) {
    const history = await load(source, coin("BTC"), options).result;
    expect(closesOf(history)).toEqual({ "2026-12-21": "46000.1", "2026-12-22": "46677.58" });
    expect(history.currency).toBe("USDT");
    expect(history.latest).toMatchObject({ day: "2026-12-23", asOf: new Date(options.now) });
    expect(history.latest?.price.toString()).toBe("46865.7");
  }
});

test("交易所没有这个币时说清楚，不当成格式错误", async () => {
  // 查询 BGB 和一个不存在的币时的真实响应。
  const replies = {
    "GET data-api.binance.vision/api/v3/klines": {
      status: 400,
      body: { code: -1121, msg: "Invalid symbol." },
    },
    "GET www.okx.com/api/v5/market/history-candles": {
      code: "51001",
      data: [],
      msg: "Instrument ID, Instrument ID code, or Spread ID doesn't exist.",
    },
    "GET api.gateio.ws/api/v4/spot/candlesticks": {
      status: 400,
      body: { label: "INVALID_CURRENCY_PAIR", message: "Invalid currency pair BGB_USDT" },
    },
    "GET api.bitget.com/api/v2/spot/market/candles": {
      status: 400,
      body: { code: "40034", msg: "Parameter BGBUSDT does not exist", data: null },
    },
  };
  const options = { from: "2026-12-21", now: "2026-12-22T17:00:00Z", replies };
  for (const source of [binance, okx, gate, bitget]) {
    await expect(load(source, coin("BGB"), options).result).rejects.toThrow(
      `${source.id} 没有 BGB 的行情。`,
    );
  }
});

test("Bitget 分页取，每页不超过接口上限", async () => {
  const replies = {
    "GET api.bitget.com/api/v2/spot/market/candles": { code: "00000", data: [] },
  };
  const options = { from: "2025-12-25", now: "2026-12-24T04:00:00Z", replies };
  const { result, requests } = load(bitget, coin("BGB"), options);
  await result.catch(() => {});
  const ranges = requests.map(({ url }) =>
    ["startTime", "endTime"].map((name) =>
      new Date(Number(url.searchParams.get(name))).toISOString(),
    ),
  );
  expect(ranges).toEqual([
    ["2025-12-24T16:00:00.000Z", "2026-07-12T15:59:59.999Z"],
    ["2026-07-12T16:00:00.000Z", "2027-01-28T15:59:59.999Z"],
  ]);
});

test("USDT 以自己计价，不需要联网", async () => {
  const options = { from: "2026-12-22", now: "2026-12-23T17:00:00Z", replies: {} };
  const { result, requests } = load(binance, coin("USDT"), options);
  expect(await result).toMatchObject({ currency: "USDT", latest: { day: "2026-12-24" } });
  expect(closesOf(await result)).toEqual({ "2026-12-22": "1", "2026-12-23": "1" });
  expect(requests).toEqual([]);
});

test("股价在交易时段每 15 分钟取一次，收盘后再取一次，周末不取", () => {
  const next = (now: string) => nextStockCheck("US", new Date(now)).toISOString();
  expect(next("2026-12-23T15:00:00Z")).toBe("2026-12-23T15:15:00.000Z");
  expect(next("2026-12-23T21:05:00Z")).toBe("2026-12-23T21:15:00.000Z");
  expect(next("2026-12-23T21:15:00Z")).toBe("2026-12-24T14:30:00.000Z");
  expect(next("2026-12-25T21:15:00Z")).toBe("2026-12-28T14:30:00.000Z");
  // 夏令时提前一小时开盘。
  expect(next("2026-07-01T00:00:00Z")).toBe("2026-07-01T13:30:00.000Z");
  expect(nextStockCheck("CN", new Date("2026-12-24T07:10:00Z")).toISOString()).toBe(
    "2026-12-24T07:15:00.000Z",
  );
});

test("基金净值在晚上每小时查一次", () => {
  const next = (now: string) => nextFundCheck(new Date(now)).toISOString();
  expect(next("2026-12-24T12:00:00Z")).toBe("2026-12-24T13:00:00.000Z");
  expect(next("2026-12-24T09:00:00Z")).toBe("2026-12-24T11:00:00.000Z");
  expect(next("2026-12-23T17:00:00Z")).toBe("2026-12-23T23:00:00.000Z");
});
