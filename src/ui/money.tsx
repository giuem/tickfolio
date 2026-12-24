import { Show } from "solid-js";
import { useDisplay } from "./display";
import { directionOf, formatMoney } from "./format";
import { toneClass } from "./tone";

export function Money(props: {
  /** 十进制字符串，单位是当前显示货币。 */
  value: string;
  signed?: boolean;
  /** 按涨跌上色。 */
  colored?: boolean;
  /** 显示两位小数。small 把小数部分缩小，用于总资产。 */
  cents?: "small" | "normal";
}) {
  const display = useDisplay();
  const parts = () =>
    formatMoney(props.value, {
      currency: display.currency(),
      hidden: display.hidden(),
      signed: props.signed,
      cents: props.cents !== undefined,
    }).split(".");

  return (
    <span
      class={[
        "whitespace-nowrap",
        props.colored && toneClass[directionOf(props.value, props.cents ? 2 : 0)],
      ]}
    >
      {parts()[0]}
      <Show when={parts()[1]}>
        <span
          class={
            props.cents === "small" && "text-[0.55em] font-medium tracking-[-0.01em] text-muted"
          }
        >
          .{parts()[1]}
        </span>
      </Show>
    </span>
  );
}
