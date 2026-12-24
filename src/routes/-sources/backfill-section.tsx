import { useRouter } from "@tanstack/solid-router";
import { Show, createSignal, untrack } from "solid-js";
import {
  type Source,
  cancelBackfill,
  loadEarliestDay,
  resumeBackfill,
  startBackfill,
} from "~/server/accounts/functions";
import { Button } from "~/ui/button";
import { formatDate } from "~/ui/format";
import { TextField } from "~/ui/text-field";
import { FormError } from "./connect-dialog";
import { createSubmit } from "./submit";

export const isBackfilling = ({ backfill }: Source) =>
  backfill !== undefined && !backfill.isFinished;

const SHOWN_DAYS = 3;

function describeMissing({ history: { missing } }: Source) {
  const shown = missing.slice(0, SHOWN_DAYS).map(formatDate).join("、");
  return missing.length > SHOWN_DAYS ? `${shown}等 ${missing.length} 天` : shown;
}

/** 补接入以前的历史，以及中间缺的日子。在后台进行，关闭页面不影响。 */
export function BackfillSection(props: { source: Source; note: string }) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const [since, setSince] = createSignal(untrack(() => props.source.suggestedSince ?? ""));
  const [finding, setFinding] = createSignal(false);
  const accountId = () => props.source.id;
  const change = async (action: () => Promise<{ error?: string } | void>) => {
    if (await submit(action)) await router.invalidate();
  };
  const start = (from: string) =>
    change(() => startBackfill({ data: { accountId: accountId(), since: from } }));
  const pickEarliest = async () => {
    setFinding(true);
    await submit(async () => {
      const found = await loadEarliestDay({ data: { accountId: accountId() } });
      if ("error" in found) return found;
      setSince(found.day);
    });
    setFinding(false);
  };
  return (
    <div class="grid gap-3">
      <Show when={!isBackfilling(props.source) && props.source.history.missing.length > 0}>
        <div class="flex items-center justify-between gap-4">
          <p>中间缺少 {describeMissing(props.source)}的数据。</p>
          <Button disabled={pending()} onClick={() => start(props.source.history.since!)}>
            补上
          </Button>
        </div>
      </Show>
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
              void start(since());
            }}
          >
            <div class="flex items-end gap-2">
              <TextField
                label="从哪天开始"
                type="date"
                value={since()}
                onChange={setSince}
                max={props.source.history.since}
                required
              />
              <Button disabled={pending()} onClick={pickEarliest}>
                {finding() ? "正在查…" : "最早"}
              </Button>
            </div>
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
            <div class="flex shrink-0 gap-2">
              <Show when={task().lastError}>
                <Button
                  disabled={pending()}
                  onClick={() => change(() => resumeBackfill({ data: { accountId: accountId() } }))}
                >
                  重试
                </Button>
              </Show>
              <Button
                disabled={pending()}
                onClick={() => change(() => cancelBackfill({ data: { accountId: accountId() } }))}
              >
                停止
              </Button>
            </div>
          </div>
        )}
      </Show>
      <FormError message={error()} />
    </div>
  );
}
