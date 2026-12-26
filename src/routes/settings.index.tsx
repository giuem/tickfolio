import { Link, createFileRoute, useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal } from "solid-js";
import { z } from "zod";
import {
  type SharedCredentials,
  loadSharedCredentials,
  replaceCredentials,
} from "~/server/accounts/functions";
import { changePassword } from "~/server/auth/functions";
import { MIN_PASSWORD_LENGTH } from "~/server/auth/rules";
import { loadAgentAccess } from "~/server/mcp/functions";
import { filterSearch } from "~/ui/account-filter";
import { AddSourceLink } from "~/ui/add-source-link";
import { Button, buttonVariants } from "~/ui/button";
import { TextField } from "~/ui/text-field";
import { AgentSection } from "./-settings/agent-section";
import { CredentialFields, FormError, WaitHint } from "./-sources/connect-dialog";
import { Quotas } from "./-sources/quotas";
import { createSubmit } from "./-sources/submit";

export const Route = createFileRoute("/settings/")({
  // 这一页不筛选，保留它是为了回到其他页面时继续按同样的标签和账户筛选。
  validateSearch: z.object(filterSearch),
  loader: async () => {
    const [shared, access] = await Promise.all([loadSharedCredentials(), loadAgentAccess()]);
    return { shared, access };
  },
  component: SettingsPage,
});

function SettingsPage() {
  const data = Route.useLoaderData();
  return (
    <>
      <h1 class="text-title font-semibold">设置</h1>
      <For each={data().shared} keyed={(shared) => shared.providerId}>
        {(shared) => <SharedCredentialsSection shared={shared()} />}
      </For>
      <section class="mt-10 max-w-120">
        <h2 class="font-semibold">后台任务</h2>
        <p class="mt-1 mb-4 text-muted">
          账户同步、补历史、价格、汇率和每日数据重算。可以查看运行情况，也可以马上执行。
        </p>
        <Link to="/settings/jobs" class={["inline-block", buttonVariants.secondary]}>
          查看后台任务
        </Link>
      </section>
      <AgentSection access={data().access} />
      <PasswordSection />
    </>
  );
}

/** 几个账户共用的 API key，在这里一起换掉。 */
function SharedCredentialsSection(props: { shared: SharedCredentials }) {
  const router = useRouter();
  const { pending, slow, error, submit } = createSubmit();
  const [input, setInput] = createSignal<Record<string, string>>({});
  const [replaced, setReplaced] = createSignal<number>();
  const title = () => props.shared.fields.map((field) => field.label).join("、");

  const replace = async () => {
    setReplaced(undefined);
    await submit(async () => {
      const result = await replaceCredentials({
        data: { providerId: props.shared.providerId, input: input() },
      });
      if ("error" in result) return result;
      setInput({});
      setReplaced(result.replaced);
      await router.invalidate();
    });
  };

  return (
    <section class="mt-6 max-w-120">
      <h2 class="font-semibold">{title()}</h2>
      <Show
        when={props.shared.names.length > 0}
        fallback={
          <>
            <p class="mt-1 mb-4 text-muted">
              还没有{props.shared.providerName}。添加第一个时填写 key，以后都会沿用。
            </p>
            <AddSourceLink />
          </>
        }
      >
        <p class="mt-1 text-muted">
          {props.shared.names.length} 个{props.shared.providerName}会一起换成新的：
          {props.shared.names.join("、")}。历史数据不变。
        </p>
        <Quotas quotas={props.shared.quotas} note={props.shared.quotaNote} />
        <form
          class="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void replace();
          }}
        >
          <CredentialFields fields={props.shared.fields} values={input()} onChange={setInput} />
          <FormError message={error()} />
          <WaitHint show={slow()} />
          <Show when={replaced()}>
            {(count) => <p role="status">已经换好，{count()} 个账户都在用新的。</p>}
          </Show>
          <div>
            <Button variant="primary" type="submit" disabled={pending()}>
              {pending() ? "正在测试…" : "测试并全部替换"}
            </Button>
          </div>
        </form>
      </Show>
    </section>
  );
}

function PasswordSection() {
  const { pending, error, submit } = createSubmit();
  const [current, setCurrent] = createSignal("");
  const [next, setNext] = createSignal("");
  const [confirm, setConfirm] = createSignal("");
  const [changed, setChanged] = createSignal(false);

  const change = async () => {
    setChanged(false);
    const done = await submit(async () => {
      if (next() !== confirm()) return { error: "两次输入的新密码不一致。" };
      return changePassword({ data: { current: current(), next: next() } });
    });
    if (!done) return;
    setCurrent("");
    setNext("");
    setConfirm("");
    setChanged(true);
  };

  return (
    <section class="mt-10 max-w-120">
      <h2 class="font-semibold">修改密码</h2>
      <p class="mt-1 text-muted">修改后，其他设备需要用新密码重新登录。</p>
      <form
        class="mt-4 grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void change();
        }}
      >
        <TextField
          label="当前密码"
          type="password"
          value={current()}
          onChange={setCurrent}
          autocomplete="current-password"
          required
        />
        <TextField
          label="新密码"
          type="password"
          value={next()}
          onChange={setNext}
          hint={`至少 ${MIN_PASSWORD_LENGTH} 位。`}
          autocomplete="new-password"
          required
        />
        <TextField
          label="再输一次新密码"
          type="password"
          value={confirm()}
          onChange={setConfirm}
          autocomplete="new-password"
          required
        />
        <FormError message={error()} />
        <Show when={changed()}>
          <p role="status">密码已修改。</p>
        </Show>
        <div>
          <Button variant="primary" type="submit" disabled={pending()}>
            修改密码
          </Button>
        </div>
      </form>
    </section>
  );
}
