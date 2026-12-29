/** 时间范围的选项，总览和资产详情共用。 */
export const ranges = [
  { value: "1w", label: "1 周" },
  { value: "1m", label: "1 月" },
  { value: "3m", label: "3 月" },
  { value: "ytd", label: "今年" },
  { value: "1y", label: "1 年" },
  { value: "all", label: "全部" },
] as const;

interface Span {
  from: string;
  to: string;
}

/** 按钮上放得下的短日期，例如“24/3/1–24/8/31”。 */
export const formatSpan = ({ from, to }: Span) =>
  [from, to].map((day) => day.slice(2).split("-").map(Number).join("/")).join("–");

/** 自选的日期有什么问题，写在对应的输入框下面。没有问题时返回 undefined。 */
export function checkSpan({ from, to }: Span, { first, last }: { first: string; last: string }) {
  if (!from) return { from: "请选择开始日期。" };
  if (!to) return { to: "请选择结束日期。" };
  if (from > to) return { to: "结束日期不能早于开始日期。" };
  if (from < first) return { from: `最早可以选 ${first}。` };
  if (to > last) return { to: `最晚可以选 ${last}。` };
  return undefined;
}
