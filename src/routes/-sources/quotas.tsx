import { For, Show } from "solid-js";
import type { QuotaView } from "~/server/accounts/quotas";
import { formatNumber } from "~/ui/format";

/** 每个 API key 今天还能请求多少次。通常只有一个 key，有几个时写明是哪些账户在用。 */
export function Quotas(props: { quotas: QuotaView[]; note?: string }) {
  return (
    <Show when={props.quotas.length > 0}>
      <div class="mt-3">
        <For each={props.quotas} keyed={({ id }) => id}>
          {(quota) => (
            <p>
              {props.quotas.length > 1 && `${quota().names.join("、")}：`}
              {remainingLabel(quota())}
            </p>
          )}
        </For>
        <p class="text-caption text-muted">{props.note}</p>
      </div>
    </Show>
  );
}

function remainingLabel({ limit, remaining }: QuotaView) {
  const total = formatNumber(String(limit));
  return remaining === undefined
    ? `每日额度已经重置，共 ${total} 次。`
    : `今日剩余 ${formatNumber(String(remaining))} / ${total} 次。`;
}
