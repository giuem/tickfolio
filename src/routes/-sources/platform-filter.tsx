import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";

/** 按平台筛选数据源，样子和标签筛选一样。只有一个平台时不显示。 */
export function PlatformFilter(props: {
  platforms: readonly { id: string; name: string }[];
  selected: string | undefined;
}) {
  return (
    <Show when={props.platforms.length > 1}>
      <nav aria-label="按平台筛选" class="mb-2 flex flex-wrap gap-2">
        <For
          each={[{ id: undefined, name: "全部平台" }, ...props.platforms]}
          keyed={(option) => option.id}
        >
          {(option) => (
            <Link
              to="."
              search={(previous: object) => ({ ...previous, platform: option().id })}
              resetScroll={false}
              data-selected={option().id === props.selected ? "" : undefined}
              class="rounded-control border border-line px-2.5 py-0.75 text-control text-muted hover:text-text data-selected:border-accent data-selected:bg-accent-soft data-selected:font-semibold data-selected:text-text"
            >
              {option().name}
            </Link>
          )}
        </For>
      </nav>
    </Show>
  );
}
