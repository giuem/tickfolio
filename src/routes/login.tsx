import { createFileRoute } from "@tanstack/solid-router";
import { Show } from "solid-js";
import { z } from "zod";
import { loadHasPasskeys } from "~/server/auth/functions";
import { handleLogin } from "~/server/auth/handlers";
import { LoginLimiter } from "~/server/auth/limiter";
import { getDb } from "~/server/db/client";
import { Button } from "~/ui/button";
import { loginWithPasskey } from "~/ui/passkey";
import { PasswordField, PasswordPage } from "~/ui/password-page";
import { FormError } from "./-sources/connect-dialog";
import { createSubmit } from "./-sources/submit";

const limiter = new LoginLimiter();

export const Route = createFileRoute("/login")({
  validateSearch: z.object({
    error: z.literal("wrong").optional().catch(undefined),
    wait: z.coerce.number().int().positive().optional().catch(undefined),
  }),
  server: {
    handlers: { POST: ({ request }) => handleLogin(getDb(), limiter, request) },
  },
  loader: () => loadHasPasskeys(),
  component: LoginPage,
});

function LoginPage() {
  const search = Route.useSearch();
  const hasPasskeys = Route.useLoaderData();
  const error = () => {
    const { wait, error } = search();
    if (wait) return `输错次数过多，请 ${wait} 秒后再试。`;
    return error && "密码不对。";
  };
  return (
    <PasswordPage
      title="登录"
      error={error()}
      submit="登录"
      footer={
        <Show when={hasPasskeys()}>
          <PasskeyLogin />
        </Show>
      }
    >
      <PasswordField name="password" label="密码" autocomplete="current-password" />
    </PasswordPage>
  );
}

function PasskeyLogin() {
  const { pending, error, submit } = createSubmit();
  const login = async () => {
    // 整页跳转，让服务端按登录后的状态重新渲染。
    if (await submit(loginWithPasskey)) window.location.assign("/");
  };
  return (
    <div class="mt-6 grid gap-4 border-t border-line pt-6">
      <FormError message={error()} />
      <div>
        <Button disabled={pending()} onClick={login}>
          用 passkey 登录
        </Button>
      </div>
    </div>
  );
}
