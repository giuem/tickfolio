import { directionOf, formatPercent } from "./format";
import { toneClass } from "./tone";

export function Percent(props: {
  /** 十进制字符串表示的比例，"0.0142" 显示为 1.42%。 */
  value: string;
  signed?: boolean;
  /** 按涨跌上色。 */
  colored?: boolean;
  /** 小数位数，默认 2。 */
  digits?: 1 | 2;
}) {
  const digits = () => props.digits ?? 2;
  return (
    <span
      class={[
        "whitespace-nowrap",
        props.colored && toneClass[directionOf(props.value, digits() + 2)],
      ]}
    >
      {formatPercent(props.value, { digits: digits(), signed: props.signed })}
    </span>
  );
}
