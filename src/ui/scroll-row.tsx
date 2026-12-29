import type { JSX } from "@solidjs/web";
import { createEffect, createSignal } from "solid-js";

/** 放不下时可以左右滑动的一行。选中的一项滑到了外面时，自动滑回来。 */
export function ScrollRow(props: {
  /** 找到选中那一项的选择器。 */
  selected: string;
  /** 选中的内容，变化时重新检查。 */
  watch: unknown;
  class?: string;
  children: JSX.Element;
}) {
  const [row, setRow] = createSignal<HTMLDivElement>();
  createEffect(
    () => [row(), props.selected, props.watch] as const,
    ([container, selector]) => {
      const item = container?.querySelector(selector);
      if (!container || !item) return;
      const [outer, inner] = [container.getBoundingClientRect(), item.getBoundingClientRect()];
      if (inner.left < outer.left) container.scrollLeft -= outer.left - inner.left;
      else if (inner.right > outer.right) container.scrollLeft += inner.right - outer.right;
    },
  );
  return (
    // 四周留出 4px，否则键盘焦点的外框会被裁掉。
    <div
      ref={setRow}
      class={["-m-1 flex min-w-0 overflow-x-auto p-1 [scrollbar-width:none]", props.class]}
    >
      {props.children}
    </div>
  );
}
