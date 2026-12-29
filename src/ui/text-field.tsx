import { Input } from "@ui-sdk/solid/input";
import { Show } from "solid-js";
import { FormField, type FormFieldProps, controlClass } from "./form-field";
import { SecretInput } from "./secret-input";

export function TextField(
  props: FormFieldProps & {
    value: string;
    onChange: (value: string) => void;
    type?: "text" | "password" | "date";
    /** 最早和最晚的日期，格式 YYYY-MM-DD。 */
    min?: string;
    max?: string;
    maxlength?: number;
    /** 数量、金额用 decimal，手机会弹出数字键盘。 */
    inputmode?: "decimal";
    placeholder?: string;
    /** 默认 off。 */
    autocomplete?: string;
    required?: boolean;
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
      <Show
        when={props.type === "password"}
        fallback={
          <Input
            type={props.type ?? "text"}
            min={props.min}
            max={props.max}
            maxlength={props.maxlength}
            inputmode={props.inputmode}
            value={props.value}
            onValueChange={(value) => props.onChange(value)}
            placeholder={props.placeholder}
            autocomplete={props.autocomplete ?? "off"}
            required={props.required}
            class={[controlClass, "placeholder:text-muted"]}
          />
        }
      >
        <SecretInput
          value={props.value}
          onChange={props.onChange}
          placeholder={props.placeholder}
          autocomplete={props.autocomplete ?? "off"}
          required={props.required}
        />
      </Show>
    </FormField>
  );
}
