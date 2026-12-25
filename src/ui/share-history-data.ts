export interface ShareSeries {
  label: string;
  /** 每一天占总资产的比例，和 days 逐日对应。负债和卖出的期权是负数。 */
  shares: readonly string[];
}

export interface BandRow {
  day: number;
  from: number;
  to: number;
}

const DAY = 86_400_000;

/**
 * 把各项占比叠起来，每天从 0 叠到 1。x 是距第一天的天数。
 * 和占比条一样，负数不占高度，其余的按比例铺满。
 */
export function layoutShareHistory(days: readonly string[], series: readonly ShareSeries[]) {
  const firstDay = Date.parse(days[0]!) / DAY;
  const offsets = days.map((day) => Date.parse(day) / DAY - firstDay);
  const parts = series.map(({ shares }) => shares.map((share) => Math.max(0, Number(share))));
  const totals = days.map((_, index) => parts.reduce((sum, part) => sum + part[index]!, 0));
  const tops = days.map(() => 0);
  const bands = parts.map((part): BandRow[] =>
    part.map((share, index) => {
      const from = tops[index]!;
      const to = from + (totals[index]! > 0 ? share / totals[index]! : 0);
      tops[index] = to;
      return { day: offsets[index]!, from, to };
    }),
  );
  return { firstDay, lastDay: offsets.at(-1)!, bands };
}
