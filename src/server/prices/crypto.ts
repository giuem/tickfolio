import { z } from "zod";
import { addDays, startOfDay, toDay } from "../calendar";
import { decimalString } from "../decimal";
import { NoQuotesError } from "../providers/errors";
import { parseResponse, requestJson } from "../providers/http";
import { findBenchmark } from "./benchmarks";
import { fromDailyBars } from "./sessions";
import type { Instrument, PriceHistory, PriceSource } from "./types";

const DAY = 24 * 3_600_000;
const isCoin = (instrument: Instrument) =>
  (instrument.kind === "crypto" && instrument.market === "") || !!findBenchmark(instrument)?.coin;
const milliseconds = z.string().transform((text) => new Date(Number(text)));

/** 交易所的价格以 USDT 计价。USDT 自己恒为 1，它对美元的价格在汇率表里。 */
function tetherItself(from: string, now: Date): PriceHistory {
  const bars = [];
  for (let day = from; day <= toDay(now); day = addDays(day, 1)) {
    bars.push({ day, price: decimalString.parse("1") });
  }
  return { currency: "USDT", ...fromDailyBars(bars, now) };
}

type LoadBars = (
  ...args: Parameters<PriceSource["load"]>
) => Promise<Parameters<typeof fromDailyBars>[0]>;

const coinSource = (id: string, loadBars: LoadBars): PriceSource => ({
  id,
  supports: isCoin,
  async load(ctx, instrument, from) {
    if (instrument.symbol === "USDT") return tetherItself(from, ctx.now);
    const bars = await loadBars(ctx, instrument, from);
    if (bars.length === 0) throw new NoQuotesError(`${id} 没有 ${instrument.symbol} 的行情。`);
    return { currency: "USDT", ...fromDailyBars(bars, ctx.now) };
  },
});

/** 交易所用错误码表示没有这个交易对，不是故障，也不是格式变了。 */
const isUnlisted = (body: unknown, field: string, code: string) =>
  (body as Record<string, unknown> | null)?.[field] === code;

/** 按时间段分页，每页的天数不超过接口上限。 */
function* pages(from: string, now: Date, size: number) {
  const end = toDay(now);
  for (let start = from; start <= end; start = addDays(start, size)) {
    yield { start: startOfDay(start), end: startOfDay(addDays(start, size)) };
  }
}

const binanceKlines = z.array(
  z.tuple([milliseconds, z.string(), z.string(), z.string(), decimalString], z.unknown()),
);

/** 主站拒绝美国 IP，行情专用域名没有限制。timeZone=8 让日线按北京时间切分。 */
export const binance = coinSource("binance", async (ctx, { symbol }, from) => {
  const bars = [];
  for (const { start, end } of pages(from, ctx.now, 1000)) {
    const url = new URL("https://data-api.binance.vision/api/v3/klines");
    url.search = new URLSearchParams({
      symbol: `${symbol}USDT`,
      interval: "1d",
      timeZone: "8",
      startTime: String(start.getTime()),
      endTime: String(end.getTime() - 1),
      limit: "1000",
    }).toString();
    const { body } = await requestJson(ctx, url);
    if (isUnlisted(body, "code", "-1121")) return [];
    for (const [opened, , , , price] of parseResponse(binanceKlines, body, "币安行情")) {
      bars.push({ day: toDay(opened), price });
    }
  }
  return bars;
});

const okxCandles = z.object({
  data: z.array(
    z.tuple([milliseconds, z.string(), z.string(), z.string(), decimalString], z.unknown()),
  ),
});

/** OKX 的 1D 按北京时间切分。after 和 before 分别是时间的上界和下界，都不包含端点。 */
export const okx = coinSource("okx", async (ctx, { symbol }, from) => {
  const bars = [];
  for (const { start, end } of pages(from, ctx.now, 100)) {
    const url = new URL("https://www.okx.com/api/v5/market/history-candles");
    url.search = new URLSearchParams({
      instId: `${symbol}-USDT`,
      bar: "1D",
      before: String(start.getTime() - 1),
      after: String(end.getTime()),
      limit: "100",
    }).toString();
    const { body } = await requestJson(ctx, url);
    for (const [opened, , , , price] of parseResponse(okxCandles, body, "OKX 行情").data) {
      bars.push({ day: toDay(opened), price });
    }
  }
  return bars;
});

const gateCandles = z.array(
  z.tuple([z.string().transform(Number), z.string(), decimalString], z.unknown()),
);

/** Gate 的日线按 UTC 切分，所以取 8 小时线，北京时间每天最后一根在 UTC 16 点结束。 */
export const gate = coinSource("gate", async (ctx, { symbol }, from) => {
  const closes = new Map<string, { day: string; price: z.infer<typeof decimalString> }>();
  for (const { start, end } of pages(from, ctx.now, 300)) {
    const url = new URL("https://api.gateio.ws/api/v4/spot/candlesticks");
    url.search = new URLSearchParams({
      currency_pair: `${symbol}_USDT`,
      interval: "8h",
      from: String(start.getTime() / 1000),
      to: String(Math.floor(Math.min(end.getTime() - 1000, ctx.now.getTime()) / 1000)),
    }).toString();
    const { body } = await requestJson(ctx, url);
    if (isUnlisted(body, "label", "INVALID_CURRENCY_PAIR")) return [];
    for (const [opened, , price] of parseResponse(gateCandles, body, "Gate 行情")) {
      const day = toDay(new Date(opened * 1000));
      closes.set(day, { day, price });
    }
  }
  return [...closes.values()];
});

/**
 * 1day 按北京时间切分，1Dutc 才是按 UTC。
 * 一次最多返回 300 条，超过时不报错，只留下最近的，所以每页不能超过 300 天。
 */
export const bitget = coinSource("bitget", async (ctx, { symbol }, from) => {
  const bars = [];
  for (const { start, end } of pages(from, ctx.now, 200)) {
    const url = new URL("https://api.bitget.com/api/v2/spot/market/candles");
    url.search = new URLSearchParams({
      symbol: `${symbol}USDT`,
      granularity: "1day",
      startTime: String(start.getTime()),
      endTime: String(end.getTime() - 1),
      limit: "200",
    }).toString();
    const { body } = await requestJson(ctx, url);
    if (isUnlisted(body, "code", "40034")) return [];
    // 和 OKX 的格式一样。
    for (const [opened, , , , price] of parseResponse(okxCandles, body, "Bitget 行情").data) {
      bars.push({ day: toDay(opened), price });
    }
  }
  return bars;
});

const krakenCandles = z.object({
  result: z.object({
    USDTZUSD: z.array(
      z.tuple([z.string(), z.string(), z.string(), z.string(), decimalString], z.unknown()),
    ),
  }),
});

type DayRate = { day: string; price: z.infer<typeof decimalString> };
/** 这两个源的日线按 UTC 切分，和北京时间差 8 小时。USDT 波动很小，直接当作当天的价格。 */
const utcDay = (seconds: string) => new Date(Number(seconds) * 1000).toISOString().slice(0, 10);

export const tetherSources: {
  id: string;
  load(ctx: Parameters<PriceSource["load"]>[0], from: string): Promise<DayRate[]>;
}[] = [
  {
    id: "kraken",
    async load(ctx, from) {
      const since = startOfDay(from).getTime() / 1000;
      const { body } = await requestJson(
        ctx,
        `https://api.kraken.com/0/public/OHLC?pair=USDTUSD&interval=1440&since=${since}`,
      );
      const { USDTZUSD } = parseResponse(krakenCandles, body, "Kraken 行情").result;
      return USDTZUSD.map(([time, , , , price]) => ({ day: utcDay(time), price }));
    },
  },
  {
    id: "coinbase",
    async load(ctx, from) {
      const start = Math.max(startOfDay(from).getTime(), ctx.now.getTime() - 299 * DAY);
      const url = new URL("https://api.exchange.coinbase.com/products/USDT-USD/candles");
      url.search = new URLSearchParams({
        granularity: "86400",
        start: new Date(start).toISOString(),
        end: ctx.now.toISOString(),
      }).toString();
      const headers = { "user-agent": "Mozilla/5.0" };
      const { body } = await requestJson(ctx, url, { headers });
      const row = z.tuple(
        [z.string(), z.string(), z.string(), z.string(), decimalString],
        z.unknown(),
      );
      return parseResponse(z.array(row), body, "Coinbase 行情").map(([time, , , , price]) => ({
        day: utcDay(time),
        price,
      }));
    },
  },
];
