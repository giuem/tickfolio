import { Link, useNavigate, useRouterState } from "@tanstack/solid-router";
import type { JSX } from "@solidjs/web";
import { For, Show, createEffect, createSignal } from "solid-js";
import type { FilterOptions } from "~/server/portfolio/scope";
import {
  type FilterSearch,
  filterChips,
  resolveSelection,
  toggleFilter,
} from "~/ui/account-filter";
import { Popover } from "~/ui/popover";
import { TagIcon } from "~/ui/tag-label";

const boxClass =
  "rounded-control border border-line text-control whitespace-nowrap text-muted data-selected:border-accent data-selected:bg-accent-soft data-selected:font-semibold data-selected:text-text";
const chipClass = `${boxClass} inline-flex shrink-0 items-center gap-1 px-2.5 py-0.75 hover:text-text`;

/** 只看这一个标签或账户。换了筛选就回到第一页。 */
const only = (next: FilterSearch) => (previous: object) => ({
  ...previous,
  tag: undefined,
  account: undefined,
  page: undefined,
  ...next,
});

/**
 * 按标签和账户筛选整个页面，固定一行。最上级的标签直接点，点了就只看它。
 * 下级标签、单个账户和多选在面板里。只有一个账户、也没有标签时不显示。
 */
export function AccountFilter(props: { options: FilterOptions }) {
  // 选中的看网址，不等数据取回来，连续勾选几个才不会漏掉。
  const search = useRouterState({ select: (state) => state.location.search as FilterSearch });
  const selection = () => resolveSelection(search(), props.options);
  const [row, setRow] = createSignal<HTMLDivElement>();
  // 选中的标签滑到了外面时，滑回来。
  createEffect(
    () => [row(), selection()] as const,
    ([container]) => {
      const chip = container?.querySelector("[data-selected]");
      if (!container || !chip) return;
      const [outer, inner] = [container.getBoundingClientRect(), chip.getBoundingClientRect()];
      if (inner.left < outer.left) container.scrollLeft -= outer.left - inner.left;
      else if (inner.right > outer.right) container.scrollLeft += inner.right - outer.right;
    },
  );
  return (
    <Show when={props.options.tags.length > 0 || props.options.accounts.length > 1}>
      <nav aria-label="按标签和账户筛选" class="mb-4 flex items-center gap-2">
        <Link
          to="."
          search={only({})}
          resetScroll={false}
          // aria-current 由 Link 按网址决定，分不清没有筛选的情况。
          data-selected={selection().scope ? undefined : ""}
          class={chipClass}
        >
          全部
        </Link>
        <Show when={props.options.tags.length > 0}>
          {/* 四周留出 4px，否则键盘焦点的外框会被裁掉。 */}
          <div
            ref={setRow}
            class="-m-1 flex min-w-0 gap-2 overflow-x-auto p-1 [scrollbar-width:none]"
          >
            <For
              each={filterChips(props.options.tags, selection().tags)}
              keyed={(chip) => chip.tag.id}
            >
              {(chip) => (
                <Link
                  to="."
                  search={only({ tag: chip().tag.id })}
                  resetScroll={false}
                  data-selected={chip().selected ? "" : undefined}
                  class={chipClass}
                >
                  <TagIcon icon={chip().tag.icon} color={chip().tag.color} />
                  {chip().text}
                </Link>
              )}
            </For>
          </div>
        </Show>
        <Picker options={props.options} selection={selection()} />
      </nav>
    </Show>
  );
}

type Selection = ReturnType<
  typeof resolveSelection<FilterOptions["tags"][number], FilterOptions["accounts"][number]>
>;

/** 打开面板的按钮，单独选了账户时写出它们。 */
function Picker(props: { options: FilterOptions; selection: Selection }) {
  const navigate = useNavigate();
  const [open, setOpen] = createSignal(false);
  /** 打开面板后有没有改过。连续勾选几个，后退一次就能回到打开之前。 */
  let changed = false;
  const change = (next: (previous: FilterSearch) => object) => {
    void navigate({
      to: ".",
      search: (previous: FilterSearch) => ({ ...previous, page: undefined, ...next(previous) }),
      replace: changed,
      resetScroll: false,
    });
    changed = true;
  };
  const label = () => {
    const { accounts } = props.selection;
    if (accounts.length === 0) return "选择账户";
    return accounts.length === 1
      ? accounts[0]!.name
      : `${accounts[0]!.name} 等 ${accounts.length} 个账户`;
  };
  return (
    <div
      data-selected={props.selection.accounts.length > 0 ? "" : undefined}
      class={[boxClass, "flex shrink-0"]}
    >
      <Popover
        label="选择标签和账户"
        open={open()}
        onOpenChange={(next) => {
          if (next) changed = false;
          setOpen(next);
        }}
        triggerClass="flex items-center gap-1 rounded-control py-0.75 pr-1.5 pl-2.5 hover:text-text"
        trigger={
          <>
            <span class="max-w-32 truncate sm:max-w-56">{label()}</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2" />
            </svg>
          </>
        }
      >
        <Panel
          options={props.options}
          selection={props.selection}
          onToggle={(kind, id) =>
            change((previous) => toggleFilter(previous, props.options, kind, id))
          }
          onClear={() => change(() => ({ tag: undefined, account: undefined }))}
          onClose={() => setOpen(false)}
        />
      </Popover>
      <Show when={props.selection.accounts.length > 0}>
        <button
          type="button"
          aria-label="取消单独选的账户"
          title="取消单独选的账户"
          class="rounded-control pr-2 pl-1 text-muted hover:text-text"
          onClick={() => {
            changed = false;
            change(() => ({ account: undefined }));
          }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M5 5l14 14M19 5 5 19" stroke="currentColor" stroke-width="2.5" />
          </svg>
        </button>
      </Show>
    </div>
  );
}

function Panel(props: {
  options: FilterOptions;
  selection: Selection;
  onToggle: (kind: keyof FilterSearch, id: number) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = createSignal("");
  const matches = ({ name }: { name: string }) =>
    name.toLowerCase().includes(query().trim().toLowerCase());
  const tags = () => props.options.tags.filter(matches);
  const accounts = () => props.options.accounts.filter(matches);
  const isChosen = (items: readonly { id: number }[], id: number) =>
    items.some((item) => item.id === id);
  /** 上级已经选中的标签。 */
  const isCoveredTag = (id: number) =>
    props.selection.tags.some((tag) => tag.id !== id && tag.tagIds.includes(id));
  const isCoveredAccount = (id: number) =>
    props.selection.tags.some(({ scope }) => scope.includes(id));
  return (
    <>
      <input
        type="search"
        aria-label="查找标签或账户"
        placeholder="查找标签或账户"
        autocomplete="off"
        value={query()}
        onInput={(event) => setQuery(event.currentTarget.value)}
        class="shrink-0 border-b border-line bg-transparent px-3 py-2 outline-none placeholder:text-muted"
      />
      <div class="min-h-0 flex-1 overflow-y-auto p-1">
        <Show when={tags().length > 0}>
          <Section title="标签">
            <For each={tags()} keyed={(tag) => tag.id}>
              {(tag) => (
                <Row
                  name={tag().name}
                  search={{ tag: tag().id }}
                  // 查找时上级不一定列出来，所以不缩进，写完整名称。
                  depth={query().trim() ? 0 : tag().depth}
                  checked={isChosen(props.selection.tags, tag().id)}
                  covered={isCoveredTag(tag().id)}
                  detail={`${tag().scope.length} 个账户`}
                  onToggle={() => props.onToggle("tag", tag().id)}
                  onOnly={props.onClose}
                >
                  <TagIcon icon={tag().icon} color={tag().color} />
                  <span class="truncate">{query().trim() ? tag().name : tag().label}</span>
                </Row>
              )}
            </For>
          </Section>
        </Show>
        <Show when={accounts().length > 0}>
          <Section title="账户">
            <For each={accounts()} keyed={(account) => account.id}>
              {(account) => (
                <Row
                  name={account().name}
                  search={{ account: account().id }}
                  depth={0}
                  checked={isChosen(props.selection.accounts, account().id)}
                  covered={isCoveredAccount(account().id)}
                  onToggle={() => props.onToggle("account", account().id)}
                  onOnly={props.onClose}
                >
                  <span class="truncate">{account().name}</span>
                </Row>
              )}
            </For>
          </Section>
        </Show>
        <Show when={tags().length + accounts().length === 0}>
          <p class="px-2 py-1.5 text-muted">没有找到。</p>
        </Show>
      </div>
      <div class="flex shrink-0 items-center justify-between border-t border-line px-3 py-2 text-caption text-muted">
        <span aria-live="polite">
          {props.selection.scope
            ? `共 ${props.selection.scope.length} 个账户`
            : `全部 ${props.options.accounts.length} 个账户`}
        </span>
        <Show when={props.selection.scope}>
          <button type="button" class="text-accent hover:underline" onClick={props.onClear}>
            清空
          </button>
        </Show>
      </div>
    </>
  );
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <div role="group" aria-label={props.title}>
      <p class="px-2 pt-1.5 pb-0.5 text-caption text-muted">{props.title}</p>
      {props.children}
    </div>
  );
}

/** 勾选框加入或移出多选，点名称只看这一个。 */
function Row(props: {
  name: string;
  search: FilterSearch;
  depth: number;
  checked: boolean;
  /** 选中的标签已经包含它，不能单独取消。 */
  covered: boolean;
  detail?: string;
  onToggle: () => void;
  onOnly: () => void;
  children: JSX.Element;
}) {
  return (
    <div
      class="flex items-center rounded-md hover:bg-accent-soft"
      style={{ "padding-left": `${props.depth * 1.25}rem` }}
    >
      <label class="flex self-stretch px-2">
        <input
          type="checkbox"
          aria-label={props.covered ? `${props.name}，已包含` : props.name}
          class="size-4 self-center accent-accent"
          checked={props.checked || props.covered}
          disabled={props.covered}
          onChange={() => props.onToggle()}
        />
      </label>
      <Link
        to="."
        search={only(props.search)}
        resetScroll={false}
        aria-label={`只看${props.name}`}
        title={`只看${props.name}`}
        onClick={() => props.onOnly()}
        class="flex min-w-0 flex-1 items-center gap-1 py-1.5 pr-2"
      >
        {props.children}
        <span class="ml-auto shrink-0 pl-2 text-caption text-muted">
          {props.covered ? "已包含" : props.detail}
        </span>
      </Link>
    </div>
  );
}
