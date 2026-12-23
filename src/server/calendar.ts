const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 北京时间全年固定为 UTC+8。 */
const OFFSET = 8 * HOUR;

/** 某一时刻在北京时间的日期，格式 YYYY-MM-DD。 */
export function toDay(moment: Date) {
  return new Date(moment.getTime() + OFFSET).toISOString().slice(0, 10);
}

/** 某天北京时间零点。 */
export function startOfDay(day: string) {
  return new Date(Date.parse(`${day}T00:00:00Z`) - OFFSET);
}

export function addDays(day: string, count: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);
}

/** 从 from 到 to 的每一天，包含两端。 */
export function eachDay(from: string, to: string) {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}
