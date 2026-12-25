import { and, eq, inArray } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays, startOfDay, toDay } from "../calendar";
import { instruments } from "../db/schema";
import { Ratio } from "../decimal";
import { BENCHMARKS } from "../prices/benchmarks";
import { MarketData } from "./market-data";

/**
 * 各个指数和比特币从 days 的第一天到每一天的涨跌幅。按价格算，不含股息，也不换算货币。
 * 取价的规则和持仓估值一样，所以同一天的数字可以直接比较。
 */
export async function getBenchmarks(
  tx: Transaction,
  days: string[],
  symbols = BENCHMARKS.map(({ symbol }) => symbol),
) {
  const [from] = days;
  if (!from) return [];
  const rows = await tx
    .select()
    .from(instruments)
    .where(and(eq(instruments.kind, "index"), inArray(instruments.symbol, symbols)));
  const ids = new Map(rows.map(({ symbol, id }) => [symbol, id]));
  const market = await MarketData.load(tx, [...ids.values()], from, toDay(new Date()), null);
  const endOfFirstDay = startOfDay(addDays(from, 1));
  return BENCHMARKS.flatMap(({ symbol, name }) => {
    const id = ids.get(symbol);
    const base = id === undefined ? undefined : market.quote(id, from);
    // 行情还没有取到那么早时先不显示，否则前面会是一段假的平线。
    if (id === undefined || !base || base.asOf > endOfFirstDay) return [];
    const rates = days.map((day) =>
      new Ratio(market.quote(id, day)!.price)
        .div(base.price)
        .minus(1)
        .toDecimalPlaces(8)
        .toString(),
    );
    return [{ symbol, name, rates }];
  });
}

export type BenchmarkRates = Awaited<ReturnType<typeof getBenchmarks>>[number];
