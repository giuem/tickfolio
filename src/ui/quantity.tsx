import { Show } from "solid-js";
import { useDisplay } from "./display";
import { formatRounded } from "./format";

/** 只用来查看的数量。隐藏金额时，在新数据到达之前就要先遮住。 */
export function Quantity(props: {
  /** 十进制字符串。没有数量时为空。 */
  value: string | null;
  signed?: boolean;
}) {
  const display = useDisplay();
  return (
    <Show when={!display.hidden()} fallback="••••">
      <Show when={props.value} fallback={<span class="text-muted">—</span>}>
        {(value) => (
          <>
            {props.signed && !value().startsWith("-") ? "+" : ""}
            {formatRounded(value())}
          </>
        )}
      </Show>
    </Show>
  );
}
