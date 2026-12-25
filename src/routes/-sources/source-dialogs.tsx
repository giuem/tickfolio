import { useRouter } from "@tanstack/solid-router";
import { Show, createSignal, untrack } from "solid-js";
import {
  type ProviderInfo,
  type Source,
  enableSource,
  reconnectSource,
  removeSource,
  saveSourceSettings,
} from "~/server/accounts/functions";
import { Button } from "~/ui/button";
import { Dialog } from "~/ui/dialog";
import { formatDate } from "~/ui/format";
import { Select } from "~/ui/select";
import { TextField } from "~/ui/text-field";
import { BackfillSection } from "./backfill-section";
import {
  CredentialFields,
  FormError,
  RecordCashFlows,
  scheduleOptions,
  WaitHint,
} from "./connect-dialog";
import { createSubmit } from "./submit";

interface Props {
  source: Source;
  provider: ProviderInfo;
  onClose: () => void;
}

/** 填写新的凭证。历史数据不变。 */
export function ReconnectDialog(props: Props) {
  const router = useRouter();
  const { pending, slow, error, submit } = createSubmit();
  const [input, setInput] = createSignal<Record<string, string>>({});
  const reconnect = async () => {
    const saved = await submit(async () => {
      const result = await reconnectSource({
        data: { accountId: props.source.id, input: input() },
      });
      return "error" in result ? result : undefined;
    });
    if (!saved) return;
    props.onClose();
    await router.invalidate();
  };
  return (
    <Dialog
      open
      onClose={props.onClose}
      title={`重新连接${props.source.name}`}
      description="换成新的凭证后继续更新，以前的历史数据会保留。"
    >
      <form
        class="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void reconnect();
        }}
      >
        <CredentialFields fields={props.provider.fields} values={input()} onChange={setInput} />
        <FormError message={error()} />
        <WaitHint show={slow()} />
        <div class="flex justify-end">
          <Button variant="primary" type="submit" disabled={pending()}>
            {pending() ? "正在测试…" : "测试并保存"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function SettingsDialog(props: Props) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const [name, setName] = createSignal(untrack(() => props.source.name));
  const [schedule, setSchedule] = createSignal(untrack(() => props.source.schedule));
  const [recordCashFlows, setRecordCashFlows] = createSignal(
    untrack(() => props.source.recordCashFlows),
  );
  const [confirming, setConfirming] = createSignal(false);

  const apply = async (action: () => Promise<void>) => {
    if (!(await submit(action))) return;
    props.onClose();
    await router.invalidate();
  };
  const accountId = () => props.source.id;
  const isDisabled = () => props.source.status === "disabled";

  return (
    <Show
      when={!confirming()}
      fallback={
        <Dialog
          open
          onClose={props.onClose}
          title={`删除${props.source.name}`}
          description={`${describeHistory(props.source)}总览里以前的金额也会相应减少。删除后无法恢复。`}
          actions={
            <>
              <Button onClick={() => setConfirming(false)}>取消</Button>
              <Button
                variant="primary"
                disabled={pending()}
                onClick={() => apply(() => removeSource({ data: { accountId: accountId() } }))}
              >
                删除
              </Button>
            </>
          }
        >
          <Show when={error()}>
            <FormError message={error()} />
          </Show>
        </Dialog>
      }
    >
      <Dialog open onClose={props.onClose} title={`${props.source.name}的设置`}>
        <form
          class="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void apply(() =>
              saveSourceSettings({
                data: {
                  accountId: accountId(),
                  name: name(),
                  schedule: schedule(),
                  recordCashFlows: recordCashFlows(),
                },
              }),
            );
          }}
        >
          <TextField label="名称" value={name()} onChange={setName} required />
          <Show when={!props.source.isManual}>
            <Select
              label="更新频率"
              options={scheduleOptions(props.provider)}
              value={schedule()}
              onChange={setSchedule}
            />
            <RecordCashFlows checked={recordCashFlows()} onChange={setRecordCashFlows} />
          </Show>
          <FormError message={error()} />
          <div>
            <Button variant="primary" type="submit" disabled={pending()}>
              保存
            </Button>
          </div>
        </form>
        <div class="mt-6 grid gap-4 border-t border-line pt-4">
          <Show when={!isDisabled() && props.provider.historyNote}>
            {(note) => <BackfillSection source={props.source} note={note()} />}
          </Show>
          <Show when={!props.source.isManual}>
            <div class="flex items-center justify-between gap-4">
              <p class="text-muted">
                {isDisabled()
                  ? "启用后马上更新一次，再按原来的频率更新。"
                  : "停用后不再更新，资产仍按最后一次的持仓计入。"}
              </p>
              <Button
                disabled={pending()}
                onClick={() =>
                  apply(() =>
                    enableSource({ data: { accountId: accountId(), enabled: isDisabled() } }),
                  )
                }
              >
                {isDisabled() ? "启用" : "停用"}
              </Button>
            </div>
          </Show>
          <div class="flex items-center justify-between gap-4">
            <p class="text-muted">连同历史数据一起删除。</p>
            <Button onClick={() => setConfirming(true)}>删除…</Button>
          </div>
        </div>
      </Dialog>
    </Show>
  );
}

function describeHistory({ history: { since, snapshots, cashFlows } }: Source) {
  if (!since) return "这个账户还没有历史数据。";
  const flows = cashFlows > 0 ? `、${cashFlows} 条出入金` : "";
  return `会删除 ${formatDate(since)}以来的 ${snapshots} 份持仓记录${flows}和全部收益历史。`;
}
