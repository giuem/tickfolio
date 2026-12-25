import type { Transaction } from "../accounts/snapshots";
import { Decimal } from "../decimal";
import { getBenchmarks } from "./benchmarks";
import type { DisplayCurrency } from "./calculate";
import { getPerformance } from "./performance";
import type { Scope } from "./scope";

/** 最多显示几个月。 */
const MONTHS = 24;
const COMPARED = "SPX";

/** 从 through 所在的月份往前数，第一个要显示的月份的前一天。 */
function baselineOfMonths(through: string) {
  const [year, month] = through.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month - MONTHS, 0)).toISOString().slice(0, 10);
}

/** 两个累计收益率之间的收益率。之前已经亏完时没有意义。 */
function rateBetween(before: string, after: string) {
  const base = new Decimal(before).plus(1);
  if (!base.gt(0)) return null;
  return new Decimal(after).plus(1).div(base).minus(1).toDecimalPlaces(6).toString();
}

/** 最近每个月的收益率和收益，以及标普 500 同期的涨跌幅。第一个月从有数据的那天算起，这个月算到现在。 */
export async function getMonthly(
  tx: Transaction,
  currency: DisplayCurrency,
  through: string,
  scope?: Scope,
) {
  const performance = await getPerformance(tx, currency, baselineOfMonths(through), scope);
  const points = performance?.points ?? [];
  const monthOf = (index: number) => points[index]?.date.slice(0, 7);
  /** 期初，以及之后每个月的最后一天。 */
  const ends = points.flatMap((_, index) =>
    index === 0 || monthOf(index) !== monthOf(index + 1) ? [index] : [],
  );
  const [benchmark] = await getBenchmarks(
    tx,
    ends.map((index) => points[index]!.date),
    [COMPARED],
  );
  const months = ends.slice(1).flatMap((end, order) => {
    const start = ends[order]!;
    const rate = rateBetween(points[start]!.rate, points[end]!.rate);
    if (rate === null) return [];
    return [
      {
        /** 例如 "2026-12"。 */
        month: monthOf(end)!,
        rate,
        gain: Decimal.sum(0, ...points.slice(start + 1, end + 1).map(({ gain }) => gain)),
        compared: benchmark
          ? rateBetween(benchmark.rates[order]!, benchmark.rates[order + 1]!)
          : null,
      },
    ];
  });
  return { months, compared: benchmark?.name ?? null };
}
