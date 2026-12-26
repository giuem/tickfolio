import { createFileRoute, useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal } from "solid-js";
import {
  type Passkey,
  changePassword,
  loadPasskeys,
  removePasskey,
  savePasskey,
  startPasskey,
} from "~/server/auth/functions";
import { MIN_PASSWORD_LENGTH } from "~/server/auth/rules";
import { Button } from "~/ui/button";
import { Dialog } from "~/ui/dialog";
import { formatMoment } from "~/ui/format";
import { createPasskey } from "~/ui/passkey";
import { TextField } from "~/ui/text-field";
import { FormError } from "./-sources/connect-dialog";
import { createSubmit } from "./-sources/submit";

export const Route = createFileRoute("/settings/login")({
  loader: () => loadPasskeys(),
  component: LoginSettingsPage,
});

function LoginSettingsPage() {
  return (
    <div class="max-w-120 space-y-8">
      <PasswordSection />
      <PasskeySection />
    </div>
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
    <section>
      <h2 class="font-semibold">密码</h2>
      <p class="mt-1 text-muted">修改后，其他设备需要重新登录。已经添加的 passkey 还能用。</p>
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

/** 登录用的 passkey：添加、查看用没用过、删除。 */
function PasskeySection() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const [name, setName] = createSignal("");
  const [removing, setRemoving] = createSignal<Passkey>();

  const add = () =>
    submit(async () => {
      // 先检查，避免设备上已经建好，这里却没有保存。
      if (!name().trim()) return { error: "请填写名称。" };
      const started = await startPasskey();
      if (started.error !== undefined) return { error: started.error };
      const created = await createPasskey(started.options);
      if (created.error !== undefined) return { error: created.error };
      const saved = await savePasskey({ data: { name: name(), response: created.response } });
      if (saved.error !== undefined) return saved;
      setName("");
      await router.invalidate();
    });

  return (
    <section>
      <h2 class="font-semibold">Passkey</h2>
      <p class="mt-1 text-muted">
        添加后，可以用指纹、面容或设备密码登录，不用输入 Tickfolio 的密码，原来的密码也还能用。每个
        passkey 只能在添加时的地址使用，修改密码不会让它失效。
      </p>
      <ul class="mt-4 border-t border-line empty:hidden">
        <For each={data().passkeys} keyed={({ id }) => id}>
          {(passkey) => (
            <li class="flex items-center justify-between gap-4 border-b border-line py-2.25">
              <div class="min-w-0">
                <p class="break-words">{passkey().name}</p>
                <p class="text-caption break-words text-muted">
                  {describeUse(passkey(), data().now)}
                </p>
              </div>
              <Button onClick={() => setRemoving(passkey())}>删除…</Button>
            </li>
          )}
        </For>
      </ul>
      <form
        class="mt-4 grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <TextField
          label="新 passkey 的名称"
          value={name()}
          onChange={setName}
          placeholder="例如 iPhone"
          maxlength={50}
          required
        />
        <FormError message={error()} />
        <div>
          <Button variant="primary" type="submit" disabled={pending()}>
            添加 passkey
          </Button>
        </div>
      </form>
      <Show when={removing()} keyed>
        {(passkey) => <RemoveDialog passkey={passkey} onClose={() => setRemoving(undefined)} />}
      </Show>
    </section>
  );
}

function describeUse({ origin, createdAt, lastUsedAt }: Passkey, now: string) {
  const used = lastUsedAt ? `${formatMoment(lastUsedAt, now)}用过` : "还没有用过";
  return `${formatMoment(createdAt, now)}在 ${new URL(origin).host} 添加，${used}`;
}

function RemoveDialog(props: { passkey: Passkey; onClose: () => void }) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const remove = async () => {
    if (!(await submit(() => removePasskey({ data: { id: props.passkey.id } })))) return;
    props.onClose();
    await router.invalidate();
  };
  return (
    <Dialog
      open
      onClose={props.onClose}
      title={`删除“${props.passkey.name}”`}
      description="以后不能再用它登录。已经登录的设备不会退出，要让它们退出，请修改密码。"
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
