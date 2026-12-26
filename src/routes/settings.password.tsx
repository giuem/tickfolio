import { createFileRoute } from "@tanstack/solid-router";
import { Show, createSignal } from "solid-js";
import { changePassword } from "~/server/auth/functions";
import { MIN_PASSWORD_LENGTH } from "~/server/auth/rules";
import { Button } from "~/ui/button";
import { TextField } from "~/ui/text-field";
import { FormError } from "./-sources/connect-dialog";
import { createSubmit } from "./-sources/submit";

export const Route = createFileRoute("/settings/password")({
  component: PasswordPage,
});

function PasswordPage() {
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
    <div class="max-w-120">
      <p class="text-muted">修改后，其他设备需要用新密码重新登录。</p>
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
    </div>
  );
}
