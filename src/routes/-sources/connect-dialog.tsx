import { useNavigate, useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal, untrack } from "solid-js";
import { type ProviderInfo, type Source, connectSource } from "~/server/accounts/functions";
import { Button } from "~/ui/button";
import { Dialog } from "~/ui/dialog";
import { Select } from "~/ui/select";
import { TextField } from "~/ui/text-field";
import { intervalLabel } from "./labels";
import { createSubmit } from "./submit";

type Schedule = Source["schedule"];

export function scheduleOptions(provider: ProviderInfo) {
  return provider.schedules.map(({ schedule, interval }) => ({
    value: schedule,
    label:
      schedule === "default"
        ? `使用推荐设置（${intervalLabel(interval)}）`
        : intervalLabel(interval),
  }));
}

/** 按平台需要的凭证生成输入框。 */
export function CredentialFields(props: {
  provider: ProviderInfo;
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  return (
    <For each={props.provider.fields}>
      {(field) => (
        <TextField
          label={field.optional ? `${field.label}（选填）` : field.label}
          name={field.name}
          type={field.secret ? "password" : "text"}
          placeholder={field.placeholder}
          value={props.values[field.name] ?? ""}
          onChange={(value) => props.onChange({ ...props.values, [field.name]: value })}
          required={!field.optional}
        />
      )}
    </For>
  );
}

export function FormError(props: { message: string | undefined }) {
  return (
    <Show when={props.message}>
      <p role="alert" class="rounded-control bg-warn-soft px-3 py-2">
        {props.message}
      </p>
    </Show>
  );
}

/** 有的平台收到请求后才生成报表，第一次可能要等几分钟。 */
export function WaitHint(props: { show: boolean }) {
  return (
    <Show when={props.show}>
      <p role="status" class="text-muted">
        还在等平台返回数据，有的平台需要几分钟。
      </p>
    </Show>
  );
}

/** 选择平台，连接新的数据源。 */
export function ConnectDialog(props: {
  providers: readonly ProviderInfo[];
  /** 已有账户的名称，用来避免默认名称重复。 */
  names: readonly string[];
  onClose: () => void;
}) {
  const [picked, setPicked] = createSignal(untrack(() => props.providers[0]!.id));
  return (
    <Dialog open onClose={props.onClose} title="添加数据源">
      <div class="mb-6 flex flex-wrap gap-2">
        <For each={props.providers}>
          {(candidate) => (
            <button
              type="button"
              aria-pressed={candidate.id === picked() ? "true" : "false"}
              class="rounded-control border border-line px-3 py-1.5 hover:border-line-strong aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:font-semibold"
              onClick={() => setPicked(candidate.id)}
            >
              {candidate.name}
            </button>
          )}
        </For>
      </div>
      {/* 按 id 重建：页面数据重新加载时，已经填写的内容要保留。 */}
      <Show when={picked()} keyed>
        {(id) => (
          <ConnectForm
            provider={props.providers.find((candidate) => candidate.id === id)!}
            names={props.names}
            onConnected={props.onClose}
          />
        )}
      </Show>
    </Dialog>
  );
}

function defaultName(base: string, taken: readonly string[]) {
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? base : `${base} ${index}`;
    if (!taken.includes(name)) return name;
  }
}

function ConnectForm(props: {
  provider: ProviderInfo;
  names: readonly string[];
  onConnected: () => void;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const { pending, slow, error, submit } = createSubmit();
  const [name, setName] = createSignal(
    untrack(() => defaultName(props.provider.name, props.names)),
  );
  const [schedule, setSchedule] = createSignal<Schedule>("default");
  const [input, setInput] = createSignal<Record<string, string>>({});

  const connect = () =>
    submit(async () => {
      const { id: providerId, auth } = props.provider;
      const result = await connectSource({
        data: { providerId, name: name(), schedule: schedule(), input: input() },
      });
      if ("error" in result) return result;
      if ("redirect" in result) {
        window.location.assign(result.redirect);
        // 页面跳转前保持按钮不可用。
        return new Promise(() => {});
      }
      if (auth === "none") {
        const accountId = String(result.connected);
        // 替换掉打开弹窗的那条历史记录，返回时不会再弹出来。
        await navigate({ to: "/sources/$accountId", params: { accountId }, replace: true });
        return;
      }
      props.onConnected();
      await router.invalidate();
    });

  const action = () => {
    if (props.provider.auth === "oauth") return `前往${props.provider.name}授权`;
    return props.provider.auth === "none" ? "创建" : "测试并保存";
  };

  return (
    <form
      class="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <p class="whitespace-pre-line text-muted">
        {props.provider.help}
        <Show when={props.provider.auth === "fields"}>{"\n"}填写的内容会加密保存。</Show>
      </p>
      <TextField label="名称" value={name()} onChange={setName} required />
      <CredentialFields provider={props.provider} values={input()} onChange={setInput} />
      <Show when={props.provider.auth !== "none"}>
        <Select
          label="更新频率"
          options={scheduleOptions(props.provider)}
          value={schedule()}
          onChange={setSchedule}
        />
      </Show>
      <FormError message={error()} />
      <WaitHint show={slow()} />
      <div>
        <Button variant="primary" type="submit" disabled={pending()}>
          {pending() ? "正在处理…" : action()}
        </Button>
      </div>
    </form>
  );
}
