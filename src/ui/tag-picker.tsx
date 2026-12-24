import {
  Combobox,
  ComboboxContent,
  ComboboxCreate,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
  ComboboxTrigger,
} from "@ui-sdk/solid/combobox";
import { For, Show, createMemo, createSignal } from "solid-js";
import {
  cleanTagName,
  isCovered,
  lineageOf,
  TAG_NAME_MAX,
  type TagStyle,
  withoutAncestors,
} from "./tag-tree";
import { DOT } from "./tag-icons";
import { TagLabel } from "./tag-label";

interface Option extends TagStyle {
  name: string;
  own: { color: string | null };
}

const itemClass =
  "flex cursor-default items-center justify-between gap-4 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-accent-soft";

/** 显示选中的标签，点开后可以选择几个。输入的名称不存在时，可以直接新增。 */
export function TagPicker(props: {
  /** 给屏幕阅读器用的名称。 */
  label: string;
  options: readonly Option[];
  /** 选中的名称，包括新增的。 */
  value: readonly string[];
  onChange: (value: string[]) => void;
  /** 各标签自己的颜色是这些时，最上级的新标签用什么颜色。 */
  nextColor: (existing: readonly (string | null)[]) => string;
}) {
  const [button, setButton] = createSignal<HTMLButtonElement | null>(null);
  const [query, setQuery] = createSignal("");
  /** 已有的标签，加上刚新增、还没有保存的。保存时没有的上级会一起新建，所以也列出来。 */
  const all = createMemo(() => {
    const options = [...props.options];
    for (const name of props.value.flatMap(lineageOf)) {
      if (options.some((option) => option.name === name)) continue;
      const parent = lineageOf(name).at(-2);
      const above = options.find((option) => option.name === parent);
      const color = above ? null : props.nextColor(options.map(({ own }) => own.color));
      options.push({
        name,
        color: color ?? above!.color,
        icon: above?.icon ?? DOT,
        own: { color },
      });
    }
    return options;
  });
  const chosen = () => all().filter((option) => props.value.includes(option.name));
  /** 选了下级，就不再单独选它的上级。 */
  const change = (value: readonly string[]) => props.onChange(withoutAncestors(value));
  return (
    <Combobox<string, true>
      multiple
      value={[...props.value]}
      onValueChange={(value) => change(value)}
      itemToLabel={(name) => name}
      autoHighlight
      query={query()}
      onQueryChange={(next) => setQuery(next)}
      onOpenChange={(open) => {
        if (open) setQuery("");
      }}
      onOpenChangeComplete={(open) => {
        if (!open) button()?.focus();
      }}
    >
      <ComboboxTrigger
        ref={setButton}
        aria-label={[props.label, props.value.join("、")].filter(Boolean).join("：")}
        class="-mx-1 flex flex-wrap items-center gap-x-3 rounded-sm px-1 text-left text-caption text-muted hover:bg-sunken hover:text-text"
      >
        <For each={chosen()} keyed={(option) => option.name} fallback="+ 标签">
          {(option) => (
            <TagLabel name={option().name} icon={option().icon} color={option().color} />
          )}
        </For>
      </ComboboxTrigger>
      <ComboboxContent
        anchor={button()}
        align="start"
        sideOffset={4}
        class="max-h-(--available-height) w-56 overflow-y-auto rounded-control border border-line-strong bg-raised p-1 text-text outline-none"
      >
        <ComboboxInput
          autofocus
          aria-label="查找或新增标签"
          placeholder="查找或新增，用 / 分级"
          maxlength={TAG_NAME_MAX}
          class="mb-1 w-full border-b border-line bg-transparent px-2 py-1.5 outline-none placeholder:text-muted"
        />
        <ComboboxList>
          <For each={all()} keyed={(option) => option.name}>
            {(option) => (
              <ComboboxItem
                value={option().name}
                disabled={isCovered(option().name, props.value)}
                class={itemClass}
              >
                <TagLabel name={option().name} icon={option().icon} color={option().color} />
                <Show when={isCovered(option().name, props.value)}>
                  <span class="text-caption whitespace-nowrap text-muted">已包含</span>
                </Show>
                <ComboboxItemIndicator>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M20 6 9 17l-5-5" stroke="currentColor" stroke-width="2.5" />
                  </svg>
                </ComboboxItemIndicator>
              </ComboboxItem>
            )}
          </For>
          <ComboboxCreate
            class={itemClass}
            onCreate={(text) => {
              const name = cleanTagName(text);
              if (name && !props.value.includes(name)) change([...props.value, name]);
              setQuery("");
            }}
          >
            {(state) => <>新增“{cleanTagName(state.query)}”</>}
          </ComboboxCreate>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
