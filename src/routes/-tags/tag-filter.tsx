import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import { TagLabel } from "~/ui/tag-label";

interface Filter {
  tag: number | undefined;
  tags: { id: number; name: string; color: number }[];
}

/** 按标签筛选整个页面。没有标签时不显示。 */
export function TagFilter(props: { filter: Filter }) {
  const options = () => [{ id: undefined, name: "全部", color: undefined }, ...props.filter.tags];
  return (
    <Show when={props.filter.tags.length > 0}>
      <nav aria-label="按标签筛选" class="mb-4 flex flex-wrap gap-2">
        <For each={options()} keyed={(option) => option.id}>
          {(option) => (
            <Link
              to="."
              search={(previous: object) => ({ ...previous, tag: option().id })}
              resetScroll={false}
              // aria-current 由 Link 按网址决定，分不清没有筛选的情况。
              data-selected={props.filter.tag === option().id ? "" : undefined}
              class="rounded-control border border-line px-2.5 py-0.75 text-control text-muted hover:text-text data-selected:border-accent data-selected:bg-accent-soft data-selected:font-semibold data-selected:text-text"
            >
              <Show when={option().color} fallback={option().name}>
                {(color) => <TagLabel name={option().name} color={color()} />}
              </Show>
            </Link>
          )}
        </For>
      </nav>
    </Show>
  );
}
