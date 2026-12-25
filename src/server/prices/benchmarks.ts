import type { InstrumentRef } from "../providers/types";
import type { Market } from "./sessions";

interface Benchmark {
  symbol: string;
  name: string;
  /** 和 instruments 的 market 一样，加密货币没有。 */
  market: Market | "";
  currency: string;
  /** 在各个行情源里的代码，没有的表示那里取不到。 */
  yahoo?: string;
  eastmoney?: string;
  /** 交易所里的币种。 */
  coin?: string;
}

/** 用来和自己的收益率比较的指数和比特币，按显示顺序排列。 */
export const BENCHMARKS: Benchmark[] = [
  {
    symbol: "SPX",
    name: "标普 500",
    market: "US",
    currency: "USD",
    yahoo: "^GSPC",
    eastmoney: "100.SPX",
  },
  {
    symbol: "IXIC",
    name: "纳斯达克",
    market: "US",
    currency: "USD",
    yahoo: "^IXIC",
    // 东方财富的 NDX 是综合指数，纳斯达克 100 是 NDX100。
    eastmoney: "100.NDX",
  },
  {
    symbol: "HSI",
    name: "恒生指数",
    market: "HK",
    currency: "HKD",
    yahoo: "^HSI",
    eastmoney: "100.HSI",
  },
  {
    symbol: "CSI300",
    name: "沪深 300",
    market: "CN",
    currency: "CNY",
    // Yahoo 只有最新价，没有历史，不能用。
    eastmoney: "1.000300",
  },
  {
    symbol: "BTC",
    name: "比特币",
    market: "",
    currency: "USD",
    coin: "BTC",
  },
];

export const benchmarkRefs: InstrumentRef[] = BENCHMARKS.map(
  ({ symbol, name, market, currency }) => ({ kind: "index", symbol, name, market, currency }),
);

export const findBenchmark = ({ kind, symbol }: Pick<InstrumentRef, "kind" | "symbol">) =>
  kind === "index" ? BENCHMARKS.find((benchmark) => benchmark.symbol === symbol) : undefined;
