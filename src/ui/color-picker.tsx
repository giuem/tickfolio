import {
  ColorPickerArea,
  ColorPickerAreaThumb,
  ColorPickerInput,
  ColorPicker as ColorPickerRoot,
  ColorPickerSlider,
  ColorPickerSliderThumb,
} from "@ui-sdk/solid/color-picker";
import { Radio, RadioGroup } from "@ui-sdk/solid/radio";
import { For, Show, createSignal, untrack } from "solid-js";
import { controlClass } from "./form-field";
import { isCustomColor, tagColor } from "./tag-label";

const CUSTOM = "custom";
const INHERIT = "inherit";
/** 第一次点“自定义”时的颜色，和预设的都不一样。 */
const FIRST_CUSTOM = "#e0663d";

const radioClass =
  "size-7 rounded-full border-2 border-raised outline-2 outline-transparent data-checked:outline-text";
const thumbClass =
  "size-4.5 -translate-1/2 rounded-full border-2 border-white bg-(--color-picker-color) shadow-[0_0_0_1px_rgb(0_0_0/0.4)]";

/** 选一种预设颜色，或者自定义一种。值是预设颜色的序号，或者 #rrggbb，为空表示跟随上级。 */
export function ColorPicker(props: {
  label: string;
  options: readonly { value: string; label: string }[];
  value: string | null;
  /** 上级的颜色。没有上级时为空，不能选跟随。 */
  inherited: string | undefined;
  onChange: (value: string | null) => void;
}) {
  /** 正在用的自定义颜色。 */
  const current = () =>
    props.value !== null && isCustomColor(props.value) ? props.value : undefined;
  /** 改选预设颜色后仍然记住，再点“自定义”时接着用。 */
  const [custom, setCustom] = createSignal(untrack(() => current() ?? FIRST_CUSTOM));
  const change = (value: string) => {
    // 输入的颜色可以带透明度，这里不需要。
    const next = value.slice(0, 7);
    setCustom(next);
    props.onChange(next);
  };
  return (
    <div class="grid gap-1">
      <span class="font-medium">{props.label}</span>
      <RadioGroup
        aria-label={props.label}
        value={current() ? CUSTOM : (props.value ?? INHERIT)}
        onValueChange={(value) => {
          if (value === null) return;
          props.onChange(value === CUSTOM ? custom() : value === INHERIT ? null : value);
        }}
        class="flex flex-wrap gap-2"
      >
        <Show when={props.inherited}>
          {(color) => (
            <Radio
              value={INHERIT}
              class="flex h-7 items-center gap-1.5 rounded-full border border-line-strong px-2.5 text-caption outline-2 outline-transparent data-checked:outline-text"
            >
              <span
                aria-hidden="true"
                class="size-3 rounded-full"
                style={{ background: tagColor(color()) }}
              />
              跟随上级
            </Radio>
          )}
        </Show>
        <For each={props.options}>
          {(option) => (
            <Radio
              value={option.value}
              aria-label={option.label}
              title={option.label}
              class={radioClass}
              style={{ background: tagColor(option.value) }}
            />
          )}
        </For>
        <Radio
          value={CUSTOM}
          aria-label="自定义"
          title="自定义"
          class={radioClass}
          style={{
            background: current() ?? "conic-gradient(red, yellow, lime, aqua, blue, magenta, red)",
          }}
        />
      </RadioGroup>
      <Show when={current() !== undefined}>
        <ColorPickerRoot
          aria-label="自定义颜色"
          value={current()}
          onValueChange={change}
          format="hex"
          class="mt-2 grid gap-3"
        >
          <ColorPickerArea class="relative h-32 touch-none rounded-control [background:var(--color-area-background)]">
            <ColorPickerAreaThumb
              aria-label="饱和度和亮度"
              aria-valuetext={current()}
              class={thumbClass}
            />
          </ColorPickerArea>
          <ColorPickerSlider
            channel="hue"
            class="relative h-3 touch-none rounded-full [background:var(--color-slider-spectrum)]"
          >
            <ColorPickerSliderThumb aria-label="色相" class={[thumbClass, "top-1/2"]} />
          </ColorPickerSlider>
          <ColorPickerInput aria-label="颜色值" class={controlClass} />
        </ColorPickerRoot>
      </Show>
    </div>
  );
}
