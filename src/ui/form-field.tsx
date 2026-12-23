import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/solid/field";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

export interface FormFieldProps {
  label: string;
  /** 提交表单时使用的名称。 */
  name?: string;
  hint?: string;
  /** 由页面或服务端给出的错误。必填项为空时会自动提示。 */
  error?: string;
  disabled?: boolean;
}

export const controlClass =
  "w-full rounded-control border border-line-strong bg-surface px-2.5 py-2 font-normal data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-warn";

/** TextField 和 Select 共用的标签、说明和错误提示。 */
export function FormField(props: FormFieldProps & { children: JSX.Element }) {
  return (
    <Field
      name={props.name}
      disabled={props.disabled}
      invalid={props.error ? true : undefined}
      class="grid gap-1"
    >
      <FieldLabel class="font-medium">{props.label}</FieldLabel>
      {props.children}
      <Show when={props.hint}>
        <FieldDescription class="text-caption text-muted">{props.hint}</FieldDescription>
      </Show>
      <Show
        when={props.error}
        fallback={
          <FieldError match="valueMissing" class="text-caption text-warn">
            请填写此项。
          </FieldError>
        }
      >
        <FieldError match class="text-caption text-warn">
          {props.error}
        </FieldError>
      </Show>
    </Field>
  );
}
