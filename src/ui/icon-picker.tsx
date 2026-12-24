import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@ui-sdk/solid/combobox";
import { For, Show, createSignal } from "solid-js";
import { controlClass } from "./form-field";
import { DOT, findIcon, TAG_ICONS } from "./tag-icons";
import { TagIcon } from "./tag-label";

const INHERIT = "inherit";

const labelOf = (icon: string) => findIcon(icon)?.label ?? "圆点";

const itemClass =
  "flex cursor-default items-center justify-center rounded-md outline-none data-highlighted:bg-accent-soft data-selected:ring-2 data-selected:ring-accent data-selected:ring-inset";

/** 点开面板选一个图标，可以按中文或英文查找。值是图标的名称，为空表示跟随上级。 */
export function IconPicker(props: {
  label: string;
  value: string | null;
  /** 上级的图标。没有上级时为空，不能选跟随。 */
  inherited: string | undefined;
  /** 图标用这个颜色显示。 */
  color: string;
  onChange: (value: string | null) => void;
}) {
  const [button, setButton] = createSignal<HTMLButtonElement | null>(null);
  const [query, setQuery] = createSignal("");
  const shown = () => props.value ?? props.inherited ?? DOT;
  const text = () =>
    props.value === null && props.inherited !== undefined
      ? `跟随上级（${labelOf(shown())}）`
      : labelOf(shown());
  return (
    <div class="grid gap-1">
      <span class="font-medium">{props.label}</span>
      <Combobox
        value={props.value ?? (props.inherited === undefined ? DOT : INHERIT)}
        onValueChange={(value) => {
          if (value !== null) props.onChange(value === INHERIT ? null : value);
        }}
        itemToLabel={(value) => (value === INHERIT ? "跟随上级" : labelOf(value))}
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
          aria-label={`${props.label}：${text()}`}
          class={[controlClass, "flex items-center gap-2 text-left"]}
        >
          <TagIcon icon={shown()} color={props.color} size="large" />
          <span class="flex-1 truncate">{text()}</span>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2" />
          </svg>
        </ComboboxTrigger>
        <ComboboxContent
          anchor={button()}
          align="start"
          sideOffset={4}
          // 没有匹配的图标时按回车，不要提交外面的表单。
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          class="max-h-(--available-height) w-80 max-w-(--available-width) overflow-y-auto rounded-control border border-line-strong bg-raised p-1 text-text outline-none"
        >
          <ComboboxInput
            autofocus
            aria-label="查找图标"
            placeholder="查找，例如 股票、房子、btc"
            class="mb-1 w-full border-b border-line bg-transparent px-2 py-1.5 outline-none placeholder:text-muted"
          />
          <ComboboxEmpty class="px-2 py-1.5 text-muted">没有找到图标。</ComboboxEmpty>
          <ComboboxList class="grid max-h-64 grid-cols-8 gap-0.5 overflow-y-auto">
            <Show when={props.inherited}>
              {(icon) => (
                <ComboboxItem
                  value={INHERIT}
                  label="跟随上级"
                  class={[itemClass, "col-span-full gap-1.5 py-1.5"]}
                >
                  <TagIcon icon={icon()} color={props.color} />
                  跟随上级
                </ComboboxItem>
              )}
            </Show>
            <For each={[{ name: DOT, label: labelOf(DOT), keywords: [DOT] }, ...TAG_ICONS]}>
              {(icon) => (
                <ComboboxItem
                  value={icon.name}
                  label={icon.label}
                  keywords={icon.keywords}
                  aria-label={icon.label}
                  title={icon.label}
                  class={[itemClass, "aspect-square"]}
                >
                  <TagIcon icon={icon.name} color={props.color} size="large" />
                </ComboboxItem>
              )}
            </For>
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}
