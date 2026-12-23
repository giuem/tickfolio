import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

export function PasswordPage(props: {
  title: string;
  message?: string;
  error?: string;
  submit: string;
  children: JSX.Element;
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
    </section>
  );
}

export function PasswordField(props: {
  name: string;
  label: string;
  autocomplete: "current-password" | "new-password";
  minLength?: number;
}) {
  return (
    <label class="grid gap-1 font-medium">
      {props.label}
      <input
        type="password"
        name={props.name}
        required
        minlength={props.minLength}
        autocomplete={props.autocomplete}
        class="w-full rounded-control border border-line-strong bg-surface px-2.5 py-2 font-normal"
      />
    </label>
  );
}
