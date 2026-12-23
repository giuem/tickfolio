import { Decimal } from "decimal.js";
import { directionOf } from "./format";

export interface ValuePoint {
  /** 日历日期，如 "2026-12-24"。 */
  date: string;
  value: string;
  /** 本金：期初资产加上之后的净入金。 */
  principal: string;
  /** 当天的收益。第一个点是期初，它的收益不画。 */
  gain: string;
}

export interface ValueRow {
  day: number;
  value: number;
  principal: number;
}

const DAY = 86_400_000;
const WEEKLY_AFTER_DAYS = 130;
const TICK_POSITIONS = [0.9, 0.5, 0.1];

const toDay = (date: string) => Date.parse(date) / DAY;

/** 把走势数据换算成绘图坐标。x 是距第一个点的天数。 */
export function layoutValueChart(points: readonly ValuePoint[]) {
  const firstDay = toDay(points[0]!.date);
  const rows: ValueRow[] = points.map((point) => ({
    day: toDay(point.date) - firstDay,
    value: Number(point.value),
    principal: Number(point.principal),
  }));
  const lastDay = rows.at(-1)!.day;

  // 本金只在有出入金的当天变化，变化处画成竖直的台阶。
  const steps = rows.flatMap((row, index) => {
    const before = rows[index - 1]?.principal ?? row.principal;
    return before === row.principal
      ? [{ id: `${row.day}`, day: row.day, principal: row.principal }]
      : [
          { id: `${row.day}-before`, day: row.day, principal: before },
          { id: `${row.day}`, day: row.day, principal: row.principal },
        ];
  });

  const amounts = points.flatMap((point) => [point.value, point.principal]);
  const low = Decimal.min(...amounts);
  const high = Decimal.max(...amounts);
  const spread = high.minus(low);
  // 金额一直不变时也留出范围，让线落在中间。
  const padding = spread.isZero() ? Decimal.max(high.abs().times(0.01), 1) : spread.times(0.08);
  const bottom = low.minus(padding);
  const span = spread.plus(padding.times(2));

  return {
    firstDay,
    lastDay,
    rows,
    steps,
    bottom: bottom.toNumber(),
    span,
    ticks: TICK_POSITIONS.map((position) => bottom.plus(span.times(position))),
    weekly: lastDay > WEEKLY_AFTER_DAYS,
    bars: layoutBars(points, rows, lastDay),
  };
}

/** 每天一条。超过 130 天时从最后一天往前，每 7 天合并成一条。 */
function layoutBars(points: readonly ValuePoint[], rows: readonly ValueRow[], lastDay: number) {
  const width = lastDay > WEEKLY_AFTER_DAYS ? 7 : 1;
  const totals = new Map<number, Decimal>();
  for (let index = 1; index < points.length; index++) {
    const bucket = Math.floor((lastDay - rows[index]!.day) / width);
    totals.set(bucket, (totals.get(bucket) ?? new Decimal(0)).plus(points[index]!.gain));
  }
  return [...totals].map(([bucket, total]) => {
    const end = lastDay - bucket * width;
    return {
      day: (Math.max(1, end - width + 1) + end) / 2,
      gain: total.toNumber(),
      direction: directionOf(total.toFixed(), 2),
    };
  });
}

/** 日期轴标签。范围很短时不重复显示同一天。 */
export function dateTicks(firstDay: number, lastDay: number, count: number) {
  const days = new Set(
    Array.from({ length: count }, (_, index) => Math.round((index / (count - 1)) * lastDay)),
  );
  return [...days].map((day) => {
    const [year, month, date] = new Date((firstDay + day) * DAY)
      .toISOString()
      .slice(0, 10)
      .split("-")
      .map(Number);
    return {
      day,
      label: lastDay > WEEKLY_AFTER_DAYS ? `${year}/${month}` : `${month}/${date}`,
      anchor:
        day === lastDay ? ("end" as const) : day === 0 ? ("start" as const) : ("middle" as const),
    };
  });
}

/** 不完整数据的分界线位置。整段都完整时返回 null。 */
export function incompleteDay(firstDay: number, lastDay: number, before: string) {
  const day = toDay(before) - firstDay;
  return day <= 0 ? null : Math.min(day, lastDay);
}
