import { formatPercent } from "./format";

export interface RatePoint {
  /** 日历日期，如 "2026-12-24"。 */
  date: string;
  /** 从第一个点到这天的收益率，"0.0142" 是 1.42%。 */
  rate: string;
  /** 比之前的最高点低多少，没有低时是 0。 */
  drawdown: string;
}

const DAY = 86_400_000;
/** 上下各留出的空白，占整个范围的比例。 */
const PADDING = 0.06;
/** 大约分成几格。 */
const TICKS = 4;

/** 把几条收益率曲线换算成绘图坐标。x 是距第一个点的天数，others 和 points 逐日对应。 */
export function layoutRateChart(
  points: readonly RatePoint[],
  others: readonly { rates: readonly string[] }[],
) {
  const firstDay = Date.parse(points[0]!.date) / DAY;
  const days = points.map((point) => Date.parse(point.date) / DAY - firstDay);
  const toRows = (rates: readonly string[]) =>
    rates.map((rate, index) => ({ day: days[index]!, rate: Number(rate) }));
  const rows = toRows(points.map((point) => point.rate));
  const lines = others.map(({ rates }) => toRows(rates));

  const drawdowns = points.map(({ drawdown }, index) => ({
    day: days[index]!,
    drawdown: Number(drawdown),
  }));
  return {
    firstDay,
    lastDay: days.at(-1)!,
    rows,
    lines,
    drawdowns,
    ...rateRange([rows, ...lines].flatMap((line) => line.map(({ rate }) => rate))),
  };
}

/** 纵轴的范围和刻度，包含 0，上下留一点空白。 */
export function rateRange(rates: readonly number[]) {
  let [low, high] = [0, 0];
  for (const rate of rates) {
    low = Math.min(low, rate);
    high = Math.max(high, rate);
  }
  // 一直没有涨跌时也留出范围，让线落在中间。
  if (low === high) [low, high] = [-0.01, 0.01];
  const padding = (high - low) * PADDING;
  return { bottom: low - padding, top: high + padding, ticks: rateTicks(low, high) };
}

/** 间隔是 1、2、5 乘以 10 的幂的整齐刻度，包含 0。 */
export function rateTicks(low: number, high: number) {
  const rough = (high - low) / TICKS;
  const unit = 10 ** Math.floor(Math.log10(rough));
  // 取比例上最接近的间隔，刻度不会太密，也不会只剩一两条。
  const ratio = rough / unit;
  const factor =
    ratio < Math.SQRT2 ? 1 : ratio < Math.sqrt(10) ? 2 : ratio < Math.sqrt(50) ? 5 : 10;
  const step = unit * factor;
  const digits = step >= 0.00999 ? 0 : step >= 0.000999 ? 1 : 2;
  const first = Math.ceil(low / step - 1e-9);
  const last = Math.floor(high / step + 1e-9);
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const value = (first + index) * step;
    return { value, label: formatPercent(value.toFixed(6), { digits, signed: true }) };
  });
}
