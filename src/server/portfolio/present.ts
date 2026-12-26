import { Decimal } from "../decimal";

/** 金额在服务端一律是 Decimal，比例和日期是普通值，所以这里能分清哪些需要隐藏。 */
export type Presented<T> = T extends Decimal
  ? string
  : T extends readonly (infer Item)[]
    ? Presented<Item>[]
    : T extends object
      ? { [Key in keyof T]: Presented<T[Key]> }
      : T;

/** 隐藏时最大的一笔金额换算成这个数。 */
const HIDDEN_SCALE = 1_000_000;

/**
 * 转成可以发给浏览器的数据，金额变成十进制字符串。
 * 隐藏金额时按同一比例缩放，图表和占比照常显示，但网页源码里也看不到真实金额。
 */
export function present<T>(value: T, { hidden }: { hidden: boolean }): Presented<T> {
  let largest = new Decimal(0);
  const measure = (node: unknown) =>
    walk(node, (amount) => {
      largest = Decimal.max(largest, amount.abs());
      return amount;
    });
  if (hidden) measure(value);
  const write = (amount: Decimal) => {
    if (!hidden) return amount.toString();
    return largest.isZero()
      ? "0"
      : amount.times(HIDDEN_SCALE).div(largest).toDecimalPlaces(2).toString();
  };
  return walk(value, write) as Presented<T>;
}

/** 逐个替换里面的金额，其他内容不变。 */
export function walk(node: unknown, visit: (amount: Decimal) => unknown): unknown {
  if (Decimal.isDecimal(node)) return visit(node);
  if (Array.isArray(node)) return node.map((item) => walk(item, visit));
  if (typeof node !== "object" || node === null) return node;
  return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item, visit)]));
}
