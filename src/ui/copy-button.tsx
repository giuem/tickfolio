import { Show, createSignal } from "solid-js";

/** 复制成功的提示显示多久。 */
const COPIED_FOR = 1_500;

export function CopyButton(props: {
  text: string;
  /** 复制的是什么，读屏软件会念出来。 */
  label: string;
  /** 不是 https 时浏览器不让写剪贴板，要显示完整的内容，让用户自己选中复制。 */
  onBlocked: () => void;
}) {
  const [isCopied, setCopied] = createSignal(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
    } catch {
      props.onBlocked();
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), COPIED_FOR);
  };
  return (
    <button
      type="button"
      aria-label={isCopied() ? "已复制" : `复制 ${props.label}`}
      title={isCopied() ? "已复制" : "复制"}
      class="grid size-5 shrink-0 place-items-center rounded-sm hover:text-text"
      onClick={copy}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <Show
          when={isCopied()}
          fallback={
            <path
              d="M9 9h11v11H9zM5 15H4V4h11v1"
              stroke="currentColor"
              stroke-width="2"
              stroke-linejoin="round"
            />
          }
        >
          <path d="M20 6 9 17l-5-5" stroke="currentColor" stroke-width="2.5" />
        </Show>
      </svg>
    </button>
  );
}
