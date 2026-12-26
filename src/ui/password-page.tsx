import type { JSX } from "@solidjs/web";
import { Show, createUniqueId } from "solid-js";
import { SecretInput } from "./secret-input";

export function PasswordPage(props: {
  title: string;
  message?: string;
  error?: string;
  submit: string;
  children: JSX.Element;
  /** 放在表单下面，例如其他登录方式。 */
  footer?: JSX.Element;
}) {
  return (
    <section class="mx-auto mt-12 max-w-[360px]">
      <h1 class="text-title font-semibold">{props.title}</h1>
      <Show when={props.message}>
        <p class="mt-1 text-muted">{props.message}</p>
      </Show>
      <form method="post" class="mt-6 grid gap-4">
        {props.children}
        <Show when={props.error}>
          <p role="alert" class="rounded-control bg-warn-soft px-3 py-2">
            {props.error}
          </p>
        </Show>
        <button
          type="submit"
          class="justify-self-start rounded-control bg-accent px-3.5 py-1.5 font-semibold text-on-accent"
        >
          {props.submit}
        </button>
      </form>
      {props.footer}
    </section>
  );
}

export function PasswordField(props: {
  name: string;
  label: string;
  autocomplete: "current-password" | "new-password";
  minLength?: number;
}) {
  const id = createUniqueId();
  return (
    <div class="grid gap-1">
      <label for={id} class="font-medium">
        {props.label}
      </label>
      <SecretInput
        id={id}
        name={props.name}
        required
        minLength={props.minLength}
        autocomplete={props.autocomplete}
      />
    </div>
  );
}
