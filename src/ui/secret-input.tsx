import {
  PasswordInput,
  PasswordInputControl,
  PasswordInputToggle,
} from "@ui-sdk/solid/password-input";
import { createSignal } from "solid-js";
import { EyeIcon } from "./eye-icon";
import { controlClass } from "./form-field";

/** 密码和密钥的输入框，可以查看明文。提交表单时会自动变回隐藏。 */
export function SecretInput(props: {
  id?: string;
  /** 在 FormField 里不用传，会使用它的名称。 */
  name?: string;
  value?: string;
  onChange?: (value: string) => void;
  autocomplete: string;
  placeholder?: string;
  minLength?: number;
  required?: boolean;
}) {
  const [visible, setVisible] = createSignal(false);
  return (
    <PasswordInput
      name={props.name}
      value={props.value}
      onValueChange={(value) => props.onChange?.(value)}
      visible={visible()}
      onVisibleChange={(next) => setVisible(next)}
      autoComplete={props.autocomplete}
      required={props.required}
      class="relative"
    >
      <PasswordInputControl
        id={props.id}
        placeholder={props.placeholder}
        minlength={props.minLength}
        class={[controlClass, "pr-10 placeholder:text-muted"]}
      />
      <PasswordInputToggle
        aria-label="显示明文"
        title={visible() ? "隐藏明文" : "显示明文"}
        class="absolute inset-y-0 right-1 my-auto grid size-8 place-items-center rounded-control text-muted not-data-disabled:hover:text-text data-disabled:cursor-not-allowed data-disabled:opacity-50"
      >
        <EyeIcon hidden={!visible()} />
      </PasswordInputToggle>
    </PasswordInput>
  );
}
