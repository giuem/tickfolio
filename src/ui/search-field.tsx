import { Input } from "@ui-sdk/solid/input";
import { controlClass } from "./form-field";

/** 页面上的搜索框，边输入边筛选。 */
export function SearchField(props: {
  /** 给屏幕阅读器用的名称，也显示在空的输入框里。 */
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Input
      type="search"
      aria-label={props.label}
      placeholder={props.label}
      autocomplete="off"
      value={props.value}
      onValueChange={(value) => props.onChange(value)}
      class={[controlClass, "py-1.25 text-control placeholder:text-muted sm:w-56"]}
    />
  );
}
