import { Decimal } from "decimal.js";

export interface LinePoint {
  /** 日历日期，如 "2026-12-24"。 */
  date: string;
  /** 十进制字符串。 */
  value: string;
}

/** 图上标出的一天，例如加仓或减仓。 */
export interface LineMarker {
  date: string;
  isIncrease: boolean;
}

const DAY = 86_400_000;
const PADDING = 0.08;
const TICK_POSITIONS = [0.9, 0.5, 0.1];

/** 把一条线换算成绘图坐标，x 是距第一个点的天数。标记落在当天或之前最近的一个点上，更早的不画。 */
export function layoutLineChart(points: readonly LinePoint[], markers: readonly LineMarker[]) {
  const firstDay = Date.parse(points[0]!.date) / DAY;
  const rows = points.map(({ date, value }) => ({
    day: Date.parse(date) / DAY - firstDay,
    value: Number(value),
  }));
  const values = points.map(({ value }) => value);
  const [low, high] = [Decimal.min(...values), Decimal.max(...values)];
  const spread = high.minus(low);
  // 一直不变时也留出范围，让线落在中间。
  const padding = spread.isZero()
    ? Decimal.max(high.abs().times(0.01), "0.00000001")
    : spread.times(PADDING);
  const bottom = low.minus(padding);
  const span = spread.plus(padding.times(2));
  const marks = markers.flatMap(({ date, isIncrease }) => {
    const index = points.findLastIndex((point) => point.date <= date);
    return index < 0 ? [] : [{ key: date, isIncrease, ...rows[index]! }];
  });
  return {
    firstDay,
    lastDay: rows.at(-1)!.day,
    rows,
    marks,
    bottom: bottom.toNumber(),
    span,
    ticks: TICK_POSITIONS.map((position) => bottom.plus(span.times(position))),
  };
}
