import { startOfDay, toDay, addDays } from "../calendar";
import type { Decimal } from "../decimal";
import type { PriceHistory, PricePoint } from "./types";

const MINUTE = 60_000;
/** 收盘后等一会儿再取，让行情源更新到最终收盘价。 */
const SETTLE = 15 * MINUTE;
const INTRADAY = 15 * MINUTE;

const markets = {
  US: { zone: "America/New_York", open: "09:30", close: "16:00" },
  // 港股收市竞价到 16:10。
  HK: { zone: "Asia/Hong_Kong", open: "09:30", close: "16:10" },
  CN: { zone: "Asia/Shanghai", open: "09:30", close: "15:00" },
};
export type Market = keyof typeof markets;

export const isMarket = (market: string): market is Market => market in markets;

function at(market: Market, date: string, time: "open" | "close") {
  const { zone, ...times } = markets[market];
  const local = Temporal.PlainDateTime.from(`${date}T${times[time]}`);
  return new Date(local.toZonedDateTime(zone).epochMilliseconds);
}

export const sessionClose = (market: Market, date: string) => at(market, date, "close");

/** 正在常规交易时段时，返回今天开盘的时间。不知道节假日，那天会当成在交易。 */
export function openedAt(market: Market, now: Date) {
  const date = sessionDate(market, now);
  const open = at(market, date, "open");
  const isOpen = !isWeekend(date) && now >= open && now < at(market, date, "close");
  return isOpen ? open : undefined;
}

/** 某一时刻在交易所当地的日期。 */
export function sessionDate(market: Market, moment: Date) {
  const instant = Temporal.Instant.fromEpochMilliseconds(moment.getTime());
  return instant.toZonedDateTimeISO(markets[market].zone).toPlainDate().toString();
}

export const isWeekend = (date: string) =>
  [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());

/** 下一次取股价的时间。交易时段每 15 分钟一次，收盘后再取一次收盘价。节假日会多取几次，没有影响。 */
export function nextStockCheck(market: Market, now: Date) {
  for (let date = sessionDate(market, now); ; date = addDays(date, 1)) {
    if (isWeekend(date)) continue;
    const open = at(market, date, "open");
    const settled = new Date(at(market, date, "close").getTime() + SETTLE);
    if (now < open) return open;
    if (now < settled) return new Date(Math.min(now.getTime() + INTRADAY, settled.getTime()));
  }
}

const HOUR = 60 * MINUTE;
/** 基金净值在晚上公布，这段时间每小时查一次，其余时间 6 小时一次。QDII 晚一天公布，也能查到。 */
export function nextFundCheck(now: Date) {
  const evening = new Date(startOfDay(toDay(now)).getTime() + 19 * HOUR);
  if (now >= evening) return new Date(now.getTime() + HOUR);
  return new Date(Math.min(now.getTime() + 6 * HOUR, evening.getTime()));
}

/** 零点后马上取一次，用来结算前一天。 */
export function nextCryptoCheck(now: Date) {
  const midnight = startOfDay(addDays(toDay(now), 1));
  return new Date(Math.min(now.getTime() + INTRADAY, midnight.getTime()));
}

/** 到 today 为止至少应该有哪天的价格，比这更早说明沿用了旧价格。加密货币每天都有，其余的周末休市。 */
export function expectedPriceDay(kind: string, today: string) {
  let day = addDays(today, -1);
  while (kind !== "crypto" && isWeekend(day)) day = addDays(day, -1);
  return day;
}

/** 把按交易日排列的日线分成已收盘的和进行中的。没有价格的交易日，收盘后算作缺失。 */
export function fromSessionBars(
  market: Market,
  bars: { date: string; price?: Decimal }[],
  now: Date,
): Pick<PriceHistory, "closes" | "latest" | "missing"> {
  const points = [];
  const missing = [];
  for (const { date, price } of bars) {
    const asOf = at(market, date, "close");
    const day = toDay(asOf);
    const closed = now.getTime() >= asOf.getTime() + SETTLE;
    if (price) points.push({ day, price, asOf, closed });
    else if (closed) missing.push(day);
  }
  return { ...splitClosed(points, now), missing };
}

/** 把按北京时间切分的日线分成已结束的和进行中的。 */
export function fromDailyBars(bars: { day: string; price: Decimal }[], now: Date) {
  const points = bars.map(({ day, price }) => {
    const asOf = startOfDay(addDays(day, 1));
    return { day, price, asOf, closed: now >= asOf };
  });
  return splitClosed(points, now);
}

function splitClosed(points: (PricePoint & { closed: boolean })[], now: Date) {
  const sorted = points.toSorted((a, b) => (a.day < b.day ? -1 : 1));
  const strip = ({ day, price, asOf }: PricePoint) => ({ day, price, asOf });
  const closes = sorted.filter((point) => point.closed).map(strip);
  const running = sorted.findLast((point) => !point.closed);
  const latest = running ? { day: toDay(now), price: running.price, asOf: now } : closes.at(-1);
  return { closes, latest };
}
