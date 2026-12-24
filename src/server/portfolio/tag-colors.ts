/** 标签可以用的颜色，值是 tokens.css 里 --series 的序号。绿色和红色只表示涨跌，所以不在内。 */
export const TAG_COLORS = [
  { value: 1, label: "深蓝" },
  { value: 2, label: "青色" },
  { value: 3, label: "紫色" },
  { value: 4, label: "金色" },
  { value: 5, label: "玫红" },
  { value: 6, label: "灰蓝" },
  { value: 7, label: "浅灰" },
] as const;

/** 新标签用目前用得最少的颜色。 */
export function nextColor(existing: readonly { color: number }[]) {
  const uses = (value: number) => existing.filter(({ color }) => color === value).length;
  return TAG_COLORS.map(({ value }) => value).toSorted((a, b) => uses(a) - uses(b) || a - b)[0]!;
}
