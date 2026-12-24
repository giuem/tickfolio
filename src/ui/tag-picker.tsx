import {
  Combobox,
  ComboboxChip,
  ComboboxChipRemove,
  ComboboxChips,
  ComboboxContent,
  ComboboxCreate,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
} from "@ui-sdk/solid/combobox";
import { For, createMemo, createSignal } from "solid-js";
import { TagLabel } from "./tag-label";

interface Option {
  name: string;
  color: number;
}

const itemClass =
  "flex cursor-default items-center justify-between gap-4 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-accent-soft";

/** 从下拉框选择几个标签。输入的名称不存在时，可以直接新增。 */
export function TagPicker(props: {
  label: string;
  hint?: string;
  options: readonly Option[];
  /** 选中的名称，包括新增的。 */
  value: readonly string[];
  onChange: (value: string[]) => void;
  /** 已有这些标签时，新增的用什么颜色。 */
  nextColor: (existing: readonly Option[]) => number;
}) {
  const [open, setOpen] = createSignal(false);
  /** 已有的标签，加上刚新增、还没有保存的。 */
  const all = createMemo(() => {
    const options = [...props.options];
    for (const name of props.value) {
      if (options.some((option) => option.name === name)) continue;
      options.push({ name, color: props.nextColor(options) });
    }
    return options;
  });
  const colorOf = (name: string) => all().find((option) => option.name === name)!.color;
  return (
    <Combobox<string, true>
      multiple
      value={[...props.value]}
      onValueChange={(value) => props.onChange(value)}
      itemToLabel={(name) => name}
      autoHighlight
      open={open()}
      onOpenChange={(next) => setOpen(next)}
    >
      <div class="grid gap-1">
        <ComboboxLabel class="font-medium">{props.label}</ComboboxLabel>
        <ComboboxChips class="flex flex-wrap items-center gap-1.5 rounded-control border border-line-strong bg-surface px-2 py-1.5">
          <For each={props.value}>
            {(name) => (
              <ComboboxChip
                value={name}
                class="flex items-center gap-1 rounded-md bg-sunken py-0.5 pr-1 pl-2 outline-none data-highlighted:bg-accent-soft"
              >
                <TagLabel name={name} color={colorOf(name)} />
                <ComboboxChipRemove
                  aria-label={`去掉 ${name}`}
                  class="grid size-5 place-items-center rounded-sm text-muted hover:text-text"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.5" />
                  </svg>
                </ComboboxChipRemove>
              </ComboboxChip>
            )}
          </For>
          <ComboboxInput
            placeholder={props.value.length > 0 ? "" : "选择，或输入名称新增"}
            maxlength={20}
            class="min-w-24 flex-1 bg-transparent px-1 py-0.5 outline-none placeholder:text-muted"
          />
          <ComboboxTrigger
            aria-label="展开标签"
            class="grid size-6 place-items-center text-muted hover:text-text"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2" />
            </svg>
          </ComboboxTrigger>
        </ComboboxChips>
        <p class="text-caption text-muted">{props.hint}</p>
      </div>
      <ComboboxContent
        sideOffset={4}
        class="max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-control border border-line-strong bg-raised p-1 text-text outline-none"
      >
        <ComboboxList>
          <For each={all()} keyed={(option) => option.name}>
            {(option) => (
              <ComboboxItem value={option().name} class={itemClass}>
                <TagLabel name={option().name} color={option().color} />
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
            onCreate={(query) => {
              const name = query.trim();
              if (name && !props.value.includes(name)) props.onChange([...props.value, name]);
              // 收起列表，不挡住下面的保存按钮。
              setOpen(false);
            }}
          >
            {(state) => <>新增“{state.query.trim()}”</>}
          </ComboboxCreate>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
