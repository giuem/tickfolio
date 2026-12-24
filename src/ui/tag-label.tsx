/** 标签的颜色，序号来自 tokens.css 里的 --series。 */
export const tagColor = (color: number) => `var(--series-${color})`;

/** 带颜色的标签名称。 */
export function TagLabel(props: { name: string; color: number }) {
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
