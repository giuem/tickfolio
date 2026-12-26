import { type Direction, directionOf } from "./format";
import { rateRange } from "./rate-chart-data";

export interface MonthPoint {
  /** 例如 "2026-12"。 */
  month: string;
  /** 这个月的收益率，"0.0142" 是 1.42%。 */
  rate: string;
  /** 这个月赚了多少。 */
  gain: string;
  /** 用来比较的指数同期的涨跌幅。 */
  compared: string | null;
}

/** 每个月占的宽度里，柱子一共占多少。 */
const FILL = 0.7;
/** 一根柱子最宽多少像素。 */
const MAX_BAR = 18;

export interface MonthBar {
  key: string;
  from: number;
  to: number;
  rate: number;
  direction: Direction;
}

/** 每个月一组柱子，左边是自己的，右边是指数的。x 是第几个月，slot 是每个月占多少像素。 */
export function layoutMonthChart(months: readonly MonthPoint[], slot: number) {
  const isPaired = months.some(({ compared }) => compared !== null);
  const width = Math.min(FILL / (isPaired ? 2 : 1), MAX_BAR / slot);
  const toBar = (month: string, rate: string, from: number): MonthBar => ({
    key: month,
    from,
    to: from + width,
    rate: Number(rate),
    direction: directionOf(rate, 4),
  });
  const mine = months.map(({ month, rate }, index) =>
    toBar(month, rate, isPaired ? index - width : index - width / 2),
  );
  const others = months.flatMap(({ month, compared }, index) =>
    compared === null ? [] : [toBar(month, compared, index)],
  );
  return { mine, others, ...rateRange([...mine, ...others].map(({ rate }) => rate)) };
}

/** 月份标签。从最后一个月往前，隔几个月写一个。 */
export function monthTicks(months: readonly Pick<MonthPoint, "month">[], count: number) {
  const step = Math.ceil(months.length / count);
  return months.flatMap(({ month }, index) => {
    if ((months.length - 1 - index) % step !== 0) return [];
    const [year, number] = month.split("-");
    return [{ index, label: `${year}/${Number(number)}` }];
  });
}

export const monthLabel = (month: string) => {
  const [year, number] = month.split("-");
  return `${year} 年 ${Number(number)} 月`;
};
