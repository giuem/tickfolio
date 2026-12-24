import {
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  Dialog as DialogRoot,
  DialogTitle,
} from "@ui-sdk/solid/dialog";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

export function Dialog(props: {
  open: boolean;
  /** 按 Esc、点击外部或点击关闭按钮时调用。 */
  onClose: () => void;
  title: string;
  description?: string;
  children?: JSX.Element;
  /** 底部按钮，靠右排列。 */
  actions?: JSX.Element;
  /** 内容要左右分栏时使用，弹窗更宽。 */
  wide?: boolean;
}) {
  return (
    <DialogRoot
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogBackdrop class="fixed inset-0 bg-scrim" />
      <DialogContent
        class={[
          "fixed inset-0 m-auto h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-control border border-line bg-raised p-6 text-text outline-none",
          props.wide ? "max-w-220" : "max-w-120",
        ]}
      >
        <DialogTitle class="pr-8 text-title font-semibold">{props.title}</DialogTitle>
        <Show when={props.description}>
          <DialogDescription class="mt-1 text-muted">{props.description}</DialogDescription>
        </Show>
        <Show when={props.children}>
          <div class="mt-4">{props.children}</div>
        </Show>
        <Show when={props.actions}>
          <div class="mt-6 flex flex-wrap justify-end gap-2">{props.actions}</div>
        </Show>
        {/* 放在最后，打开时焦点先落在内容里的第一个控件。 */}
        <DialogClose
          aria-label="关闭"
          class="absolute top-5 right-5 grid size-8 place-items-center rounded-control text-muted hover:bg-sunken hover:text-text"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2" />
          </svg>
        </DialogClose>
      </DialogContent>
    </DialogRoot>
  );
}
