import { useRouter } from "@tanstack/solid-router";
import { Show, createSignal, untrack } from "solid-js";
import { type Source, cancelBackfill, startBackfill } from "~/server/accounts/functions";
import { Button } from "~/ui/button";
import { formatDate } from "~/ui/format";
import { TextField } from "~/ui/text-field";
import { FormError } from "./connect-dialog";
import { createSubmit } from "./submit";

export const isBackfilling = ({ backfill }: Source) =>
  backfill !== undefined && !backfill.isFinished;

/** 补接入以前的历史。在后台进行，关闭页面不影响。 */
export function BackfillSection(props: { source: Source; note: string }) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const [since, setSince] = createSignal(untrack(() => props.source.suggestedSince ?? ""));
  const accountId = () => props.source.id;
  const change = async (action: () => Promise<{ error?: string } | void>) => {
    if (await submit(action)) await router.invalidate();
  };
  return (
    <div class="grid gap-3">
      <p class="text-muted">
        <Show when={props.source.history.since}>
          {(first) => <>现在的历史从 {formatDate(first())}开始。</>}
        </Show>
        {props.note}
      </p>
      <Show
        when={isBackfilling(props.source) && props.source.backfill}
        fallback={
          <form
            class="flex items-end justify-between gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void change(() =>
                startBackfill({ data: { accountId: accountId(), since: since() } }),
              );
            }}
          >
            <TextField
              label="从哪天开始"
              type="date"
              value={since()}
              onChange={setSince}
              max={props.source.history.since}
              required
            />
            <Button type="submit" disabled={pending()}>
              补历史
            </Button>
          </form>
        }
      >
        {(task) => (
          <div class="flex items-center justify-between gap-4">
            <p role="status">
              正在补到 {formatDate(task().since)}，可以关闭页面。
              <Show when={task().lastError}>上次没有成功，会自动重试。{task().lastError}</Show>
            </p>
            <Button
              disabled={pending()}
              onClick={() => change(() => cancelBackfill({ data: { accountId: accountId() } }))}
            >
              停止
            </Button>
          </div>
        )}
      </Show>
      <FormError message={error()} />
    </div>
  );
}
