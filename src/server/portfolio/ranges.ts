import { addDays } from "../calendar";

export const RANGES = ["1w", "1m", "3m", "ytd", "1y", "all"] as const;
export type Range = (typeof RANGES)[number];

const lengths = { "1w": 7, "1m": 30, "3m": 90, "1y": 365 };

/** 期初是哪一天。返回 undefined 表示从有数据的第一天开始。 */
export function baselineOf(range: Range, today: string) {
  if (range === "all") return undefined;
  if (range === "ytd") return `${Number(today.slice(0, 4)) - 1}-12-31`;
  return addDays(today, -lengths[range]);
}
