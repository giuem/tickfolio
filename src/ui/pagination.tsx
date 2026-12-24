import {
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
  Pagination as PaginationRoot,
} from "@ui-sdk/solid/pagination";
import { For, Show } from "solid-js";

const itemClass =
  "grid h-8 min-w-8 place-items-center rounded-control px-2 text-control text-muted not-data-disabled:hover:bg-sunken not-data-disabled:hover:text-text data-current:bg-accent-soft data-current:font-semibold data-current:text-text data-disabled:cursor-not-allowed data-disabled:opacity-50";

export function Pagination(props: {
  /** 给屏幕阅读器用的名称。 */
  label: string;
  /** 从 1 开始。 */
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
}) {
  return (
    <PaginationRoot
      aria-label={props.label}
      page={props.page}
      pageCount={props.pageCount}
      onPageChange={(page) => props.onChange(page)}
    >
      <PaginationList class="flex flex-wrap items-center gap-1">
        {(state) => (
          <>
            <PaginationItem>
              <PaginationPrevious class={itemClass}>上一页</PaginationPrevious>
            </PaginationItem>
            <For each={state.items}>
              {(item) => (
                <PaginationItem>
                  <Show
                    when={typeof item === "number" && item}
                    fallback={<PaginationEllipsis class="px-1 text-muted" />}
                  >
                    {(page) => <PaginationLink page={page()} class={itemClass} />}
                  </Show>
                </PaginationItem>
              )}
            </For>
            <PaginationItem>
              <PaginationNext class={itemClass}>下一页</PaginationNext>
            </PaginationItem>
          </>
        )}
      </PaginationList>
    </PaginationRoot>
  );
}
