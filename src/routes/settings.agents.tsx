import { createFileRoute, useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal } from "solid-js";
import {
  type AgentKey,
  createAgentKey,
  loadAgentAccess,
  removeAgentKey,
} from "~/server/mcp/functions";
import { Button } from "~/ui/button";
import { CopyButton } from "~/ui/copy-button";
import { Dialog } from "~/ui/dialog";
import { formatMoment } from "~/ui/format";
import { TextField } from "~/ui/text-field";
import { FormError } from "./-sources/connect-dialog";
import { createSubmit } from "./-sources/submit";

export const Route = createFileRoute("/settings/agents")({
  loader: () => loadAgentAccess(),
  component: AgentsPage,
});

interface Created {
  id: number;
  name: string;
  token: string;
}

/** 给 AI 助手的 key：新建、查看用没用过、删除。 */
function AgentsPage() {
  const access = Route.useLoaderData();
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const [name, setName] = createSignal("");
  /** 原文只有新建时才有，离开这一页就看不到了。 */
  const [created, setCreated] = createSignal<Created>();
  const [removing, setRemoving] = createSignal<AgentKey>();

  const create = () =>
    submit(async () => {
      setCreated(await createAgentKey({ data: { name: name() } }));
      setName("");
      await router.invalidate();
    });

  return (
    <div class="max-w-120">
      <p class="text-muted">
        Claude Code、Codex、Cursor 等助手可以通过 MCP 使用这里的数据，每个助手新建一个 key。有 key
        就能查看全部金额，也能修改和删除录入的内容。修改密码不会让 key 失效，不用了要在这里删除。
      </p>
      <ul class="mt-4 border-t border-line empty:hidden">
        <For each={access().keys} keyed={({ id }) => id}>
          {(key) => (
            <li class="flex items-center justify-between gap-4 border-b border-line py-2.25">
              <div class="min-w-0">
                <p class="break-words">{key().name}</p>
                <p class="text-caption text-muted">{describeUse(key(), access().now)}</p>
              </div>
              <Button onClick={() => setRemoving(key())}>删除…</Button>
            </li>
          )}
        </For>
      </ul>
      <Show when={created()}>
        {(key) => <NewKey name={key().name} token={key().token} url={access().url} />}
      </Show>
      <form
        class="mt-4 grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <TextField
          label="新 key 的名称"
          value={name()}
          onChange={setName}
          placeholder="例如 Claude Code"
          maxlength={50}
          required
        />
        <FormError message={error()} />
        <div>
          <Button variant="primary" type="submit" disabled={pending()}>
            新建 key
          </Button>
        </div>
      </form>
      <Show when={removing()} keyed>
        {(key) => (
          <RemoveDialog
            agent={key}
            onClose={() => setRemoving(undefined)}
            onRemoved={() => {
              if (created()?.id === key.id) setCreated(undefined);
            }}
          />
        )}
      </Show>
    </div>
  );
}

function describeUse({ createdAt, lastUsedAt }: AgentKey, now: string) {
  const used = lastUsedAt ? `${formatMoment(lastUsedAt, now)}用过` : "还没有用过";
  return `${formatMoment(createdAt, now)}新建，${used}`;
}

function NewKey(props: { name: string; token: string; url: string }) {
  const header = () => `Authorization: Bearer ${props.token}`;
  return (
    <div class="mt-4 grid gap-4 rounded-control bg-sunken p-4">
      <p role="status">“{props.name}”的 key 已经建好。只显示这一次，请现在复制。</p>
      <Snippet label="key" text={props.token} />
      <Snippet
        label="Claude Code 的添加命令"
        text={`claude mcp add --scope user --transport http tickfolio ${props.url} --header "${header()}"`}
      />
      <Snippet label="其他助手要填的地址" text={props.url} />
      <Snippet label="其他助手要填的请求头" text={header()} />
    </div>
  );
}

/** 一段要复制走的内容。 */
function Snippet(props: { label: string; text: string }) {
  const [isBlocked, setBlocked] = createSignal(false);
  return (
    <div class="grid gap-1">
      <div class="flex items-center gap-1 text-caption text-muted">
        {props.label}
        <CopyButton text={props.text} label={props.label} onBlocked={() => setBlocked(true)} />
      </div>
      {/* 点一下就全部选中。 */}
      <code class="break-all select-all">{props.text}</code>
      <Show when={isBlocked()}>
        <p role="status" class="text-caption text-warn">
          浏览器不让自动复制，请点一下上面的内容，再自己复制。
        </p>
      </Show>
    </div>
  );
}

function RemoveDialog(props: { agent: AgentKey; onClose: () => void; onRemoved: () => void }) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const remove = async () => {
    if (!(await submit(() => removeAgentKey({ data: { id: props.agent.id } })))) return;
    props.onRemoved();
    props.onClose();
    await router.invalidate();
  };
  return (
    <Dialog
      open
      onClose={props.onClose}
      title={`删除“${props.agent.name}”`}
      description="用这个 key 的助手马上不能再访问。它以前改过的数据不变。"
      actions={
        <>
          <Button onClick={props.onClose}>取消</Button>
          <Button variant="primary" disabled={pending()} onClick={remove}>
            删除
          </Button>
        </>
      }
    >
      <Show when={error()}>
        <FormError message={error()} />
      </Show>
    </Dialog>
  );
}
