import { z } from "zod";
import { addDays, startOfDay } from "../calendar";
import { Decimal, decimalString } from "../decimal";
import { NoQuotesError } from "../providers/errors";
import { parseResponse, requestJson } from "../providers/http";
import { findBenchmark } from "./benchmarks";
import { fromSessionBars, isMarket, sessionDate, type Market } from "./sessions";
import type { Instrument, PriceSource } from "./types";

const isStock = ({ kind, market }: Instrument) => kind === "stock" && isMarket(market);
/** 部分接口会拒绝没有浏览器标识的请求。 */
const headers = { "user-agent": "Mozilla/5.0" };

const seconds = z.string().transform((text) => new Date(Number(text) * 1000));
const yahooChart = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: z.object({
            currency: z.string(),
            regularMarketPrice: decimalString.optional(),
            regularMarketTime: seconds.optional(),
          }),
          timestamp: z.array(seconds).default([]),
          events: z
            .object({
              splits: z
                .record(
                  z.string(),
                  z.object({ date: seconds, numerator: decimalString, denominator: decimalString }),
                )
                .default({}),
            })
            .default({ splits: {} }),
          indicators: z.object({
            quote: z.array(
              z.object({
                close: z.array(decimalString.nullable()).default([]),
                volume: z.array(decimalString.nullable()).default([]),
              }),
            ),
          }),
        }),
      )
      .min(1),
  }),
});

/** 代码不存在，或者退市后行情已经删除。 */
const yahooNotFound = z.object({
  chart: z.object({ result: z.null(), error: z.object({ code: z.literal("Not Found") }) }),
});

function yahooSymbol(instrument: Instrument) {
  const benchmark = findBenchmark(instrument);
  if (benchmark?.yahoo) return encodeURIComponent(benchmark.yahoo);
  const { market, symbol } = instrument;
  switch (market as Market) {
    case "US":
      return symbol.replace(".", "-");
    case "HK":
      return `${symbol.replace(/^0+/, "").padStart(4, "0")}.HK`;
    case "CN":
      return `${symbol}.${shanghai(symbol) ? "SS" : beijing(symbol) ? "BJ" : "SZ"}`;
  }
}

const shanghai = (symbol: string) => /^[569]/.test(symbol) && !beijing(symbol);
const beijing = (symbol: string) => /^(4|8|92)/.test(symbol);

export const yahoo: PriceSource = {
  id: "yahoo",
  supports: (instrument) => isStock(instrument) || !!findBenchmark(instrument)?.yahoo,
  async load(ctx, instrument, from) {
    const market = instrument.market as Market;
    const url = new URL(
      `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol(instrument)}`,
    );
    url.search = new URLSearchParams({
      period1: String(startOfDay(from).getTime() / 1000),
      // 一直取到现在，这样后来发生的拆股都在里面，才能还原原始价。
      period2: String(Math.ceil(ctx.now.getTime() / 1000)),
      interval: "1d",
      events: "split",
    }).toString();
    const { body } = await requestJson(ctx, url, { headers });
    if (yahooNotFound.safeParse(body).success) {
      throw new NoQuotesError(`Yahoo 没有 ${instrument.symbol} 的行情。`);
    }
    const result = parseResponse(yahooChart, body, "Yahoo 行情").chart.result[0]!;
    const splits = Object.values(result.events.splits).map(({ date, numerator, denominator }) => ({
      effectiveAt: date,
      ratio: numerator.div(denominator),
    }));
    const { close: closes, volume: volumes } = result.indicators.quote[0] ?? {
      close: [],
      volume: [],
    };
    /** 没有成交，价格却和前一天不同。有时是对的，有时差好几倍，要由备用源确认。 */
    const isDoubtful = (index: number) =>
      volumes[index]?.isZero() && !closes[index]?.eq(closes[index - 1] ?? NaN);
    const { regularMarketPrice, regularMarketTime } = result.meta;
    const lastSession = regularMarketTime && sessionDate(market, regularMarketTime);
    const bars = result.timestamp.map((opened, index) => {
      const date = sessionDate(market, opened);
      // A 股收盘后的几个小时里，当天的收盘价是空的，只有这里的最新价。
      const isLast = date === lastSession;
      const reported = isDoubtful(index) ? undefined : closes[index];
      const close = reported ?? (isLast ? regularMarketPrice : undefined);
      // 港股和 A 股的 ETF 偶尔整天没有数据，之后也不会补上。
      if (!close) return { date };
      // Yahoo 的收盘价按后来的拆股调整过，而且是单精度浮点数，这里还原成当天的原始价。
      const factor = splits
        .filter((split) => split.effectiveAt > opened)
        .reduce((product, split) => product.times(split.ratio), new Decimal(1));
      const price = close.toSignificantDigits(7).times(factor).toSignificantDigits(7);
      return { date, price };
    });
    return {
      currency: result.meta.currency,
      splits,
      ...fromSessionBars(market, bars, ctx.now),
    };
  },
};

const eastmoneyKline = z.object({
  data: z.object({ klines: z.array(z.string()) }).nullable(),
});
const currencies: Record<Market, string> = { US: "USD", HK: "HKD", CN: "CNY" };

/** 美股要区分交易所，代码里看不出来，所以依次尝试纳斯达克、纽交所和美交所。 */
function eastmoneyIds(instrument: Instrument) {
  const benchmark = findBenchmark(instrument);
  if (benchmark?.eastmoney) return [benchmark.eastmoney];
  const { market, symbol } = instrument;
  switch (market as Market) {
    case "US":
      return ["105", "106", "107"].map((prefix) => `${prefix}.${symbol.replace(".", "_")}`);
    case "HK":
      return [`116.${symbol.padStart(5, "0")}`];
    case "CN":
      return [`${shanghai(symbol) ? 1 : 0}.${symbol}`];
  }
}

export const eastmoney: PriceSource = {
  id: "eastmoney",
  supports: (instrument) => isStock(instrument) || !!findBenchmark(instrument)?.eastmoney,
  async load(ctx, instrument, from) {
    const market = instrument.market as Market;
    for (const secid of eastmoneyIds(instrument)) {
      const url = new URL("https://push2his.eastmoney.com/api/qt/stock/kline/get");
      url.search = new URLSearchParams({
        secid,
        klt: "101",
        fqt: "0",
        beg: addDays(from, -1).replaceAll("-", ""),
        end: "20500101",
        fields1: "f1",
        fields2: "f51,f53",
      }).toString();
      const { body } = await requestJson(ctx, url, { headers });
      const { data } = parseResponse(eastmoneyKline, body, "东方财富行情");
      if (!data) continue;
      const bars = data.klines.map((line) => {
        const [date, close] = line.split(",") as [string, string];
        return { date, price: new Decimal(close) };
      });
      return { currency: currencies[market], ...fromSessionBars(market, bars, ctx.now) };
    }
    throw new NoQuotesError(`东方财富没有 ${instrument.symbol} 的行情。`);
  },
};
