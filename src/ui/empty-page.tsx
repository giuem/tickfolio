import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

export function EmptyPage(props: { title: string; message: string; action?: JSX.Element }) {
  return (
    <section>
      <h1 class="text-title font-semibold">{props.title}</h1>
      <p class="mt-1 text-muted">{props.message}</p>
      <Show when={props.action}>
        <div class="mt-4">{props.action}</div>
      </Show>
    </section>
  );
}
