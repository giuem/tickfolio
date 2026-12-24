/** 是自定义的 #rrggbb，不是预设颜色。 */
export const isCustomColor = (color: string) => color.startsWith("#");

/** 预设颜色的序号来自 tokens.css 里的 --series。 */
export const tagColor = (color: string) =>
  isCustomColor(color) ? color : `var(--series-${color})`;

/** 带颜色的标签名称。 */
export function TagLabel(props: { name: string; color: string }) {
  return (
    <span class="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        aria-hidden="true"
        class="size-2 rounded-full"
        style={{ background: tagColor(props.color) }}
      />
      {props.name}
    </span>
  );
}
