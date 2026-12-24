import { Show } from "solid-js";

/** 内容隐藏时，眼睛上多一条斜线。 */
export function EyeIcon(props: { hidden: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      aria-hidden="true"
    >
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      <Show when={props.hidden}>
        <path d="M4 20 20 4" />
      </Show>
    </svg>
  );
}
