import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  Select as SelectRoot,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/solid/select";
import { For } from "solid-js";
import { FormField, type FormFieldProps, controlClass } from "./form-field";

export function Select<T extends string>(
  props: FormFieldProps & {
    options: readonly { value: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
  },
) {
  return (
    <FormField
      label={props.label}
      name={props.name}
      hint={props.hint}
      error={props.error}
      disabled={props.disabled}
    >
      <SelectRoot<T>
        items={[...props.options]}
        value={props.value}
        onValueChange={(value) => {
          if (value !== null) props.onChange(value);
        }}
      >
        <SelectTrigger class={[controlClass, "flex items-center justify-between gap-2 text-left"]}>
          <SelectValue class="truncate" />
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2" />
          </svg>
        </SelectTrigger>
        <SelectContent
          sideOffset={4}
          class="max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-control border border-line-strong bg-raised p-1 text-text outline-none"
        >
          <For each={props.options}>
            {(option) => (
              <SelectItem
                value={option.value}
                class="flex cursor-default items-center justify-between gap-4 rounded-md px-2 py-1.5 outline-none data-highlighted:bg-accent-soft data-selected:font-semibold"
              >
                {option.label}
                <SelectItemIndicator>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path d="M20 6 9 17l-5-5" stroke="currentColor" stroke-width="2.5" />
                  </svg>
                </SelectItemIndicator>
              </SelectItem>
            )}
          </For>
        </SelectContent>
      </SelectRoot>
    </FormField>
  );
}
