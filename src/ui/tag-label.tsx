import { Show } from "solid-js";
import { findIcon } from "./tag-icons";
import type { TagStyle } from "./tag-tree";

/** 是自定义的 #rrggbb，不是预设颜色。 */
export const isCustomColor = (color: string) => color.startsWith("#");

/** 预设颜色的序号来自 tokens.css 里的 --series。 */
export const tagColor = (color: string) =>
  isCustomColor(color) ? color : `var(--series-${color})`;

/** 标签的图标，没有图标时是圆点。两种一样宽，上下排列时名称能对齐。 */
export function TagIcon(props: TagStyle & { size?: "small" | "large" }) {
  const box = () => (props.size === "large" ? "size-5" : "size-3.5");
  return (
    <Show
      when={findIcon(props.icon)}
      fallback={
        <span aria-hidden="true" class={["grid shrink-0 place-items-center", box()]}>
          <span class="size-2 rounded-full" style={{ background: tagColor(props.color) }} />
        </span>
      }
    >
      {(icon) => (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class={["shrink-0", box()]}
          style={{ color: tagColor(props.color) }}
          innerHTML={icon().svg}
        />
      )}
    </Show>
  );
}

/** 带图标和颜色的标签名称。 */
export function TagLabel(props: TagStyle & { name: string }) {
  return (
    <span class="inline-flex items-center gap-1 whitespace-nowrap">
      <TagIcon icon={props.icon} color={props.color} />
      {props.name}
    </span>
  );
}
