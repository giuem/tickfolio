import { z } from "zod";
import { addDays } from "../calendar";

export const RANGES = ["1w", "1m", "3m", "ytd", "1y", "all"] as const;
export type Range = (typeof RANGES)[number];

/** 自选的一段时间，包含两端，例如 2024-03-01..2024-08-31。 */
const customRange = z
  .templateLiteral([z.iso.date(), "..", z.iso.date()])
  .refine((range) => range.slice(0, 10) <= range.slice(-10));

/** 总览还可以看某一年，用数字表示，例如 2025，或者自选的一段时间。 */
export const overviewRange = z.union([
  z.enum(RANGES),
  z.number().int().min(1900).max(9999),
  customRange,
]);
export type OverviewRange = z.infer<typeof overviewRange>;

/** 某一年或者自选的时间从哪天到哪天，包含两端。其他范围都到今天，返回 undefined。 */
export function spanOf(range: OverviewRange) {
  if (typeof range === "number") return { from: `${range}-01-01`, to: `${range}-12-31` };
  const [from, to] = range.split("..");
  return from && to ? { from, to } : undefined;
}

const lengths = { "1w": 7, "1m": 30, "3m": 90, "1y": 365 };

export const isPreset = (range: OverviewRange): range is Range =>
  RANGES.some((item) => item === range);
const yearOf = (day: string) => Number(day.slice(0, 4));

/** 期初是哪一天。返回 undefined 表示从有数据的第一天开始。 */
export function baselineOf(range: OverviewRange, today: string) {
  if (!isPreset(range)) return addDays(spanOf(range)!.from, -1);
  if (range === "all") return undefined;
  if (range === "ytd") return `${yearOf(today) - 1}-12-31`;
  return addDays(today, -lengths[range]);
}

/** 最后一天是哪天，最晚是今天。 */
export function endOf(range: OverviewRange, today: string) {
  const last = spanOf(range)?.to;
  return last && last < today ? last : today;
}

/** 今年以前，从 first 之后算起可能有收益的年份，新的在前。 */
export function pastYears(first: string, today: string) {
  const oldest = yearOf(addDays(first, 1));
  const count = Math.max(0, yearOf(today) - oldest);
  return Array.from({ length: count }, (_, index) => yearOf(today) - 1 - index);
}
