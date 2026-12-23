import type { JSX } from "@solidjs/web";

export function Notice(props: { children: JSX.Element; action?: JSX.Element }) {
  return (
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-control bg-warn-soft px-4 py-3">
      <div role="status">{props.children}</div>
      {props.action}
    </div>
  );
}
