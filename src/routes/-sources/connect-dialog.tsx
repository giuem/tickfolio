import { useNavigate, useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal, untrack } from "solid-js";
import { type ProviderInfo, type Source, connectSources } from "~/server/accounts/functions";
import { Button } from "~/ui/button";
import { Checkbox } from "~/ui/checkbox";
import { Dialog } from "~/ui/dialog";
import { Select } from "~/ui/select";
import { TextField } from "~/ui/text-field";
import { applyResults, defaultName } from "./account-items";
import { AccountList, createAccountItems } from "./account-list";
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
  fields: ProviderInfo["fields"];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  return (
    <For each={props.fields}>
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

/** 要不要把充值和提现算作投入。账户之间经常互相划转时，可以关掉，自己录投入。 */
export function RecordCashFlows(props: { checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <Checkbox
      label="自动记录出入金"
      hint={
        props.checked
          ? "充值和提现算作投入和取出。"
          : "充值和提现不算投入，也不算收益，不显示在出入金页。投入要自己录。"
      }
      checked={props.checked}
      onChange={props.onChange}
    />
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
  /** 已有的账户。 */
  accounts: readonly Source[];
  onClose: () => void;
}) {
  const [picked, setPicked] = createSignal(untrack(() => props.providers[0]!.id));
  return (
    <Dialog open onClose={props.onClose} title="添加数据源" wide>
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
        {(id) => {
          const provider = () => props.providers.find((candidate) => candidate.id === id)!;
          return (
            <div class="grid gap-6 md:grid-cols-2">
              {/* 手机上只有一栏，提示排在表单前面。 */}
              <ConnectTips provider={provider()} />
              <ConnectForm
                provider={provider()}
                accounts={props.accounts}
                onConnected={props.onClose}
              />
            </div>
          );
        }}
      </Show>
    </Dialog>
  );
}

/** 怎么取得要填写的内容，以及哪些资产不包括在内。 */
function ConnectTips(props: { provider: ProviderInfo }) {
  return (
    <aside
      aria-label="提示"
      class="self-start rounded-control bg-sunken p-4 whitespace-pre-line text-muted md:order-last"
    >
      {props.provider.help}
      <Show when={props.provider.auth === "fields"}>
        <p class="mt-3">填写的内容会加密保存。</p>
      </Show>
    </aside>
  );
}

function ConnectForm(props: {
  provider: ProviderInfo;
  accounts: readonly Source[];
  onConnected: () => void;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const { pending, slow, error, submit } = createSubmit();
  const names = () => props.accounts.map((account) => account.name);
  const [name, setName] = createSignal(untrack(() => defaultName(props.provider.name, names())));
  const [schedule, setSchedule] = createSignal<Schedule>("default");
  const [recordCashFlows, setRecordCashFlows] = createSignal(true);
  const [input, setInput] = createSignal<Record<string, string>>({});

  /** 可以一次添加几个账户、每个账户各填一个的内容。 */
  const itemField = () => props.provider.fields.find((field) => field.itemPattern);
  const items = createAccountItems(() => {
    const field = itemField();
    if (!field) return undefined;
    const { label, itemPattern: pattern = "" } = field;
    return { label, pattern, baseName: props.provider.name, names: names() };
  });
  /** 同一个平台已经连接过时，可以沿用那个账户的 API key。 */
  const reusable = () =>
    itemField() &&
    props.accounts.findLast(
      ({ providerId, status }) => providerId === props.provider.id && status === "active",
    );
  const [isNewKey, setNewKey] = createSignal(false);
  const reused = () => (isNewKey() ? undefined : reusable());
  const fields = () => props.provider.fields.filter((field) => field !== itemField());

  const connectAll = async (sources: { name: string; input: Record<string, string> }[]) => {
    const { id: providerId } = props.provider;
    return connectSources({
      data: {
        providerId,
        schedule: schedule(),
        recordCashFlows: recordCashFlows(),
        sources,
        reuseFrom: reused()?.id,
      },
    });
  };

  const connectOne = () =>
    submit(async () => {
      const [result] = await connectAll([{ name: name(), input: input() }]);
      if (!result || "error" in result) return result;
      if ("redirect" in result) {
        window.location.assign(result.redirect);
        // 页面跳转前保持按钮不可用。
        return new Promise(() => {});
      }
      if (props.provider.auth === "none") {
        const accountId = String(result.connected);
        // 替换掉打开弹窗的那条历史记录，返回时不会再弹出来。
        await navigate({ to: "/sources/$accountId", params: { accountId }, replace: true });
        return;
      }
      props.onConnected();
      await router.invalidate();
    });

  /** 成功的马上保存，失败的留在列表里，改好后可以再试。 */
  const connectItems = (field: ProviderInfo["fields"][number]) => {
    const adding = items.finish();
    if (!adding) return;
    const shared = reused() ? {} : input();
    return submit(async () => {
      const results = await connectAll(
        adding.map(({ name, value }) => ({ name, input: { ...shared, [field.name]: value } })),
      );
      const errors = results.flatMap((result) => ("error" in result ? [result.error] : []));
      const added = results.length - errors.length;
      // 例如 API key 填错了，每个的原因都一样，只说一次。
      if (added === 0 && new Set(errors).size === 1) return { error: errors[0]! };
      const rest = applyResults(
        items.items(),
        adding,
        results.map((result) => ("error" in result ? result : {})),
      );
      items.setItems(rest);
      if (rest.length === 0) props.onConnected();
      if (added > 0) await router.invalidate();
      if (errors.length === 0) return;
      return {
        error: `${added > 0 ? `已经添加了 ${added} 个，` : ""}还有 ${errors.length} 个没有成功，可以再试一次，或者去掉。`,
      };
    });
  };
  const connect = () => {
    const field = itemField();
    return field ? connectItems(field) : connectOne();
  };

  const action = () => {
    if (props.provider.auth === "oauth") return `前往${props.provider.name}授权`;
    return props.provider.auth === "none" ? "创建" : "测试并保存";
  };

  return (
    <form
      class="grid content-start gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void connect();
      }}
    >
      <Show
        when={itemField()}
        fallback={<TextField label="名称" value={name()} onChange={setName} required />}
      >
        {(field) => (
          <AccountList state={items} label={field().label} placeholder={field().placeholder} />
        )}
      </Show>
      <Show
        when={reused()}
        fallback={<CredentialFields fields={fields()} values={input()} onChange={setInput} />}
      >
        {(account) => (
          <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p>
              沿用“{account().name}”的
              {fields()
                .map((field) => field.label)
                .join("、")}
              。
            </p>
            <Button variant="text" onClick={() => setNewKey(true)}>
              填写新的
            </Button>
          </div>
        )}
      </Show>
      <Show when={props.provider.auth !== "none"}>
        <Select
          label="更新频率"
          options={scheduleOptions(props.provider)}
          value={schedule()}
          onChange={setSchedule}
        />
        <RecordCashFlows checked={recordCashFlows()} onChange={setRecordCashFlows} />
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
