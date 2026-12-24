import { Radio, RadioGroup } from "@ui-sdk/solid/radio";
import { For } from "solid-js";
import { tagColor } from "./tag-label";

/** 从固定的几种颜色里选一种。 */
export function ColorPicker(props: {
  label: string;
  options: readonly { value: number; label: string }[];
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div class="grid gap-1">
      <span class="font-medium">{props.label}</span>
      <RadioGroup
        aria-label={props.label}
        value={String(props.value)}
        onValueChange={(value) => {
          if (value !== null) props.onChange(Number(value));
        }}
        class="flex flex-wrap gap-2"
      >
        <For each={props.options}>
          {(option) => (
            <Radio
              value={String(option.value)}
              aria-label={option.label}
              title={option.label}
              class="size-7 rounded-full border-2 border-raised outline-2 outline-transparent data-checked:outline-text"
              style={{ background: tagColor(option.value) }}
            />
          )}
        </For>
      </RadioGroup>
    </div>
  );
}
