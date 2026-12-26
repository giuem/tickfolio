import { For, Show, createSignal } from "solid-js";
import type { Source } from "~/server/accounts/functions";
import { CopyButton } from "~/ui/copy-button";
import { Tooltip } from "~/ui/tooltip";

/** 账户在平台上的编号，例如 UID、钱包地址。太长的只显示头尾，鼠标停上去看完整的。 */
export function PlatformIds(props: { ids: Source["platformIds"] }) {
  return <For each={props.ids}>{(id) => <PlatformId short={id.short} full={id.full} />}</For>;
}

function PlatformId(props: { short: string; full: string | undefined }) {
  const [isOpen, setOpen] = createSignal(false);
  return (
    <span class="inline-flex max-w-full items-center gap-1">
      <Show when={props.full !== undefined && props.full !== props.short} fallback={props.short}>
        <Tooltip open={isOpen()} onOpenChange={setOpen} text={props.full}>
          {props.short}
        </Tooltip>
      </Show>
      <Show when={props.full}>
        {(full) => <CopyButton text={full()} label={props.short} onBlocked={() => setOpen(true)} />}
      </Show>
    </span>
  );
}
