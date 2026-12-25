import type { InstrumentRef } from "../providers/types";
import type { Market } from "./sessions";

interface Benchmark {
  symbol: string;
  name: string;
  market: Market;
  currency: string;
  /** 两个行情源里的代码。 */
  yahoo: string;
  eastmoney: string;
}

/** 用来和自己的收益率比较的指数，按显示顺序排列。 */
export const BENCHMARKS: Benchmark[] = [
  {
    symbol: "HSI",
    name: "恒生指数",
    market: "HK",
    currency: "HKD",
    yahoo: "^HSI",
    eastmoney: "100.HSI",
  },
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
];

export const benchmarkRefs: InstrumentRef[] = BENCHMARKS.map(
  ({ symbol, name, market, currency }) => ({ kind: "index", symbol, name, market, currency }),
);

export const findBenchmark = ({ kind, symbol }: Pick<InstrumentRef, "kind" | "symbol">) =>
  kind === "index" ? BENCHMARKS.find((benchmark) => benchmark.symbol === symbol) : undefined;
