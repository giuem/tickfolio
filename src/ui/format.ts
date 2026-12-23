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
export function formatPercent(value: string, options: { digits: 1 | 2; signed?: boolean }) {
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
