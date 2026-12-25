import { Decimal } from "decimal.js";

export type Currency = "USD" | "CNY" | "HKD";
export type Direction = "gain" | "loss" | "flat";

const symbols: Record<Currency, string> = { USD: "$", CNY: "¥", HKD: "HK$" };

function format(amount: Decimal, digits: number, signed: boolean, symbol: string) {
  const rounded = amount.toDecimalPlaces(digits);
  const sign = rounded.isZero() ? "" : rounded.isNegative() ? "−" : signed ? "+" : "";
  const [whole = "", fraction] = rounded.abs().toFixed(digits).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return `${sign}${symbol}${grouped}${fraction ? `.${fraction}` : ""}`;
}

export function formatMoney(
  value: string,
  options: { currency: Currency; hidden: boolean; signed?: boolean; cents?: boolean },
) {
  const symbol = symbols[options.currency];
  if (options.hidden) return `${symbol} ••••`;
  return format(new Decimal(value), options.cents ? 2 : 0, options.signed ?? false, symbol);
}

/** value 是比例，"0.0142" 显示为 1.42%。 */
export function formatPercent(value: string, options: { digits: 0 | 1 | 2; signed?: boolean }) {
  return `${format(new Decimal(value).times(100), options.digits, options.signed ?? false, "")}%`;
}

/** 按显示精度判断涨跌，显示为 0 的数字不会带颜色。 */
export function directionOf(value: string, digits: number): Direction {
  const rounded = new Decimal(value).toDecimalPlaces(digits);
  return rounded.isZero() ? "flat" : rounded.isNegative() ? "loss" : "gain";
}

/** 占比，以比例表示。合计为 0 时都是 0。 */
export function sharesOf(values: readonly string[]) {
  const total = Decimal.sum(0, ...values);
  return values.map((value) => (total.isZero() ? "0" : new Decimal(value).div(total).toString()));
}

/** 坐标轴刻度。跨度越小保留的小数越多，避免相邻刻度显示成同一个数。 */
export function formatAxis(ticks: readonly Decimal[], span: Decimal, hidden: boolean) {
  if (hidden) return ticks.map(() => "••");
  const large = ticks.some((tick) => tick.abs().gte(10_000));
  const unit = large ? 10_000 : 1;
  const scaled = span.div(unit);
  const digits = scaled.gte(6) ? 0 : scaled.gte(0.25) ? 1 : 2;
  return ticks.map((tick) => `${format(tick.div(unit), digits, false, "")}${large ? " 万" : ""}`);
}

/** 输入和输出都是日历日期，不涉及时区。 */
export function formatDate(date: string) {
  const [year, month, day] = date.split("-");
  return `${year} 年 ${Number(month)} 月 ${Number(day)} 日`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 日期和钟点都按北京时间，和每日结算的分界一致。 */
const toBeijing = (moment: number) => new Date(moment + 8 * HOUR).toISOString();

/** 距现在多久。now 由 loader 给出，服务端和浏览器算出的文字才会一样。 */
export function formatMoment(at: string, now: string) {
  const [then, current] = [Date.parse(at), Date.parse(now)];
  const minutes = Math.floor((current - then) / MINUTE);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const [date = "", time = ""] = toBeijing(then).split("T");
  const clock = time.slice(0, 5);
  if (date === toBeijing(current).slice(0, 10)) return `今天 ${clock}`;
  if (date === toBeijing(current - 24 * HOUR).slice(0, 10)) return `昨天 ${clock}`;
  const sameYear = date.slice(0, 4) === toBeijing(current).slice(0, 4);
  return sameYear ? formatDate(date).slice(7) : formatDate(date);
}

/** 具体到分钟的时刻，过去和将来的都可以，例如“明天 07:30”“12 月 22 日 07:30”。 */
export function formatClock(at: string, now: string) {
  const [then, current] = [Date.parse(at), Date.parse(now)];
  const [date = "", time = ""] = toBeijing(then).split("T");
  const dayAt = (offset: number) => toBeijing(current + offset * 24 * HOUR).slice(0, 10);
  const nearby = ["昨天", "今天", "明天"][[-1, 0, 1].findIndex((offset) => dayAt(offset) === date)];
  const sameYear = date.slice(0, 4) === dayAt(0).slice(0, 4);
  const label = nearby ?? (sameYear ? formatDate(date).slice(7) : formatDate(date));
  return `${label} ${time.slice(0, 5)}`;
}

/** 还有多久。已经到时间的显示为“马上”。 */
export function formatUpcoming(at: string, now: string) {
  const minutes = Math.ceil((Date.parse(at) - Date.parse(now)) / MINUTE);
  if (minutes < 1) return "马上";
  return minutes < 60 ? `${minutes} 分钟后` : formatClock(at, now);
}

/** 用了多久，单位是毫秒。 */
export function formatDuration(duration: number) {
  const seconds = Math.round(duration / 1000);
  if (seconds < 1) return "不到 1 秒";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
  return `${minutes} 分 ${seconds % 60} 秒`;
}

/** 数量和单价。最多保留 8 位小数，去掉末尾的零。 */
export function formatNumber(value: string) {
  const [whole = "", fraction] = new Decimal(value).toDecimalPlaces(8).toFixed().split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return fraction ? `${grouped}.${fraction}` : grouped;
}

/** 只用来查看的数量和单价。保留两位小数，不到 1 的保留 4 位有效数字，否则 0.0003 个 BTC 会显示成 0.00。 */
export function formatRounded(value: string) {
  const number = new Decimal(value);
  if (number.isZero()) return "0";
  if (number.abs().gte(1)) return format(number, 2, false, "");
  const rounded = number.toSignificantDigits(4);
  return format(rounded, Math.max(rounded.decimalPlaces(), 2), false, "");
}
