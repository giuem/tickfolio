import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import { For } from "solid-js";

export function Segmented<T extends string>(props: {
  /** 给屏幕阅读器用的名称。 */
  label: string;
  options: readonly { value: T; label: string }[];
  /** 为空时一项都不选中。 */
  value: T | null;
  onChange: (value: T) => void;
  /** 选项较多时使用：手机上占满一行，各项等宽。 */
  stretch?: boolean;
  /** 放在 ScrollRow 里时使用：手机上不压缩文字，有空余时撑满。 */
  scroll?: boolean;
  /** 放在页头时使用：手机上留白更窄。 */
  compact?: boolean;
}) {
  return (
    <SegmentedControl<T>
      aria-label={props.label}
      value={props.value}
      onValueChange={(value) => {
        if (value !== null) props.onChange(value);
      }}
      class={[
        "inline-flex rounded-control bg-sunken p-0.5",
        props.stretch && "max-sm:w-full",
        props.scroll && "max-sm:min-w-full max-sm:shrink-0",
      ]}
    >
      <For each={props.options}>
        {(option) => (
          <SegmentedControlItem
            value={option.value}
            class={[
              "rounded-md px-2.5 py-0.75 text-control whitespace-nowrap text-muted hover:text-text data-checked:bg-raised data-checked:font-semibold data-checked:text-text",
              props.stretch && "max-sm:flex-1 max-sm:px-0.5",
              props.scroll && "max-sm:flex-auto",
              props.compact && "max-sm:px-1.75",
            ]}
          >
            {option.label}
          </SegmentedControlItem>
        )}
      </For>
    </SegmentedControl>
  );
}
