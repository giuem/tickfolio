import { Input } from "@ui-sdk/solid/input";
import { FormField, type FormFieldProps, controlClass } from "./form-field";

export function TextField(
  props: FormFieldProps & {
    value: string;
    onChange: (value: string) => void;
    type?: "text" | "password";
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
      <Input
        type={props.type ?? "text"}
        inputmode={props.inputmode}
        value={props.value}
        onValueChange={(value) => props.onChange(value)}
        placeholder={props.placeholder}
        autocomplete={props.autocomplete ?? "off"}
        required={props.required}
        class={[controlClass, "placeholder:text-muted"]}
      />
    </FormField>
  );
}
