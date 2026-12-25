import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

/** 带文字的复选框。hint 显示在下面。 */
export function Checkbox(props: {
  label: JSX.Element;
  hint?: JSX.Element;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label class="grid grid-cols-[auto_1fr] items-center gap-x-2 py-1">
      <input
        type="checkbox"
        class="size-4 accent-accent"
        checked={props.checked}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
      />
      <span>{props.label}</span>
      <Show when={props.hint}>
        <span class="col-start-2 text-caption text-muted">{props.hint}</span>
      </Show>
    </label>
  );
}
