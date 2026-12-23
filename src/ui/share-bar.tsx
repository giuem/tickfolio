import { For } from "solid-js";

export interface ShareItem {
  label: string;
  /** 十进制字符串，单位是当前显示货币。 */
  value: string;
}

export const shareColor = (index: number) => `var(--series-${(index % 7) + 1})`;

/** 占比条和 10% 刻度。数字在 ShareLegend 里，这里对屏幕阅读器隐藏。 */
export function ShareBar(props: { items: readonly ShareItem[] }) {
  return (
    <div aria-hidden="true">
      <div class="flex h-3.5 gap-0.5 overflow-hidden rounded-sm">
        <For each={props.items} keyed={false}>
          {(item, index) => (
            <span
              // 负债分组可能是负数，不占宽度。
              class={Number(item().value) > 0 ? "min-w-0.5" : "hidden"}
              style={{ flex: Math.max(0, Number(item().value)), background: shareColor(index) }}
            />
          )}
        </For>
      </div>
      <div class="mt-0.75 h-1.5 border-r border-line-strong bg-[repeating-linear-gradient(90deg,var(--line-strong)_0_1px,transparent_1px_10%)]" />
    </div>
  );
}
