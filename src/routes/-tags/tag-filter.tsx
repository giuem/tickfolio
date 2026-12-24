import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import { isWithin } from "~/ui/tag-tree";
import type { Tag } from "~/server/portfolio/tags";
import { TagLabel } from "~/ui/tag-label";

interface Filter {
  tag: number | undefined;
  tags: Pick<Tag, "id" | "name" | "label" | "color" | "icon" | "parent">[];
}

/** 按标签筛选整个页面。选中的标签有下级时，下面多一行可以继续选。没有标签时不显示。 */
export function TagFilter(props: { filter: Filter }) {
  const selected = () => props.filter.tags.find(({ id }) => id === props.filter.tag)?.name;
  /** 选中的标签，或者它的上级。 */
  const isActive = (name: string | undefined) => {
    const current = selected();
    return name === undefined || current === undefined ? name === current : isWithin(current, name);
  };
  const childrenOf = (parent: string | undefined) =>
    props.filter.tags.filter((tag) => tag.parent === parent);
  const rows = () => [
    {
      parent: undefined,
      options: [
        { id: undefined, name: undefined, label: "全部", color: undefined, icon: undefined },
        ...childrenOf(undefined),
      ],
    },
    ...props.filter.tags
      .filter(({ name }) => isActive(name))
      .map(({ name }) => ({ parent: name, options: childrenOf(name) }))
      .filter(({ options }) => options.length > 0),
  ];
  return (
    <Show when={props.filter.tags.length > 0}>
      <nav aria-label="按标签筛选" class="mb-4 grid gap-2">
        <For each={rows()} keyed={(row) => row.parent}>
          {(row) => (
            <div
              role={row().parent ? "group" : undefined}
              aria-label={row().parent && `${row().parent}的下级`}
              class="flex flex-wrap gap-2"
            >
              <For each={row().options} keyed={(option) => option.id}>
                {(option) => (
                  <Link
                    to="."
                    // 换了标签就回到第一页。
                    search={(previous: object) => ({
                      ...previous,
                      tag: option().id,
                      page: undefined,
                    })}
                    resetScroll={false}
                    // aria-current 由 Link 按网址决定，分不清没有筛选的情况。
                    data-selected={isActive(option().name) ? "" : undefined}
                    class="rounded-control border border-line px-2.5 py-0.75 text-control text-muted hover:text-text data-selected:border-accent data-selected:bg-accent-soft data-selected:font-semibold data-selected:text-text"
                  >
                    <Show when={option().icon} fallback={option().label}>
                      {(icon) => (
                        <TagLabel name={option().label} icon={icon()} color={option().color!} />
                      )}
                    </Show>
                  </Link>
                )}
              </For>
            </div>
          )}
        </For>
      </nav>
    </Show>
  );
}
