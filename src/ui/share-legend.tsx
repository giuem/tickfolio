import { For, createMemo } from "solid-js";
import { sharesOf } from "./format";
import { Money } from "./money";
import { Percent } from "./percent";
import { type ShareItem, shareColor } from "./share-bar";

/** ShareBar 的图例，两者传入相同的 items，颜色按顺序对应。 */
export function ShareLegend(props: { items: readonly ShareItem[] }) {
  const shares = createMemo(() => sharesOf(props.items.map((item) => item.value)));
  return (
    <ul>
      <For each={props.items} keyed={false}>
        {(item, index) => (
          <li class="grid grid-cols-[1fr_auto_64px] gap-3 border-b border-line py-1.75 last:border-0">
            <span>
              <span
                aria-hidden="true"
                class="mr-2 inline-block size-2 rounded-xs"
                style={{ background: shareColor(index) }}
              />
              {item().label}
            </span>
            <Money value={item().value} />
            <span class="text-right text-muted">
              <Percent value={shares()[index] ?? "0"} digits={1} />
            </span>
          </li>
        )}
      </For>
    </ul>
  );
}
