/** 预设的标签颜色，值是 tokens.css 里 --series 的序号，深色主题下会换成对应的颜色。绿色和红色只表示涨跌，所以不在内。 */
export const TAG_COLORS = [
  { value: "1", label: "深蓝" },
  { value: "2", label: "青色" },
  { value: "3", label: "紫色" },
  { value: "4", label: "金色" },
  { value: "5", label: "玫红" },
  { value: "6", label: "灰蓝" },
  { value: "7", label: "浅灰" },
] as const;

/** 最上级的新标签用目前用得最少的预设颜色。existing 是各标签自己的颜色，跟随上级的为空。 */
export function nextColor(existing: readonly (string | null)[]): string {
  const uses = (value: string) => existing.filter((color) => color === value).length;
  return TAG_COLORS.map(({ value }) => value).toSorted((a, b) => uses(a) - uses(b))[0]!;
}
