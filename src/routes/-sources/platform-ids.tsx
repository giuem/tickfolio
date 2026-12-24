import { For, Show, createSignal } from "solid-js";
import type { Source } from "~/server/accounts/functions";
import { Tooltip } from "~/ui/tooltip";

/** 复制成功的提示显示多久。 */
const COPIED_FOR = 1_500;

/** 账户在平台上的编号，例如 UID、钱包地址。太长的只显示头尾，鼠标停上去看完整的。 */
export function PlatformIds(props: { ids: Source["platformIds"] }) {
  return <For each={props.ids}>{(id) => <PlatformId short={id.short} full={id.full} />}</For>;
}

function PlatformId(props: { short: string; full: string | undefined }) {
  const [isOpen, setOpen] = createSignal(false);
  const [isCopied, setCopied] = createSignal(false);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 不是 https 时浏览器不让写剪贴板，显示完整的内容，可以自己选中复制。
      setOpen(true);
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), COPIED_FOR);
  };
  return (
    <span class="inline-flex max-w-full items-center gap-1">
      <Show when={props.full !== undefined && props.full !== props.short} fallback={props.short}>
        <Tooltip open={isOpen()} onOpenChange={setOpen} text={props.full}>
          {props.short}
        </Tooltip>
      </Show>
      <Show when={props.full}>
        {(full) => (
          <button
            type="button"
            aria-label={isCopied() ? "已复制" : `复制 ${props.short}`}
            title={isCopied() ? "已复制" : "复制"}
            class="grid size-5 shrink-0 place-items-center rounded-sm hover:text-text"
            onClick={() => copy(full())}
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
        )}
      </Show>
    </span>
  );
}
