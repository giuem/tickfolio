import { createFileRoute } from "@tanstack/solid-router";
import { z } from "zod";
import { handleLogin } from "~/server/auth/handlers";
import { LoginLimiter } from "~/server/auth/limiter";
import { getDb } from "~/server/db/client";
import { PasswordField, PasswordPage } from "~/ui/password-page";

const limiter = new LoginLimiter();

export const Route = createFileRoute("/login")({
  validateSearch: z.object({
    error: z.literal("wrong").optional().catch(undefined),
    wait: z.coerce.number().int().positive().optional().catch(undefined),
  }),
  server: {
    handlers: { POST: ({ request }) => handleLogin(getDb(), limiter, request) },
  },
  component: LoginPage,
});

function LoginPage() {
  const search = Route.useSearch();
  const error = () => {
    const { wait, error } = search();
    if (wait) return `输错次数过多，请 ${wait} 秒后再试。`;
    return error && "密码不对。";
  };
  return (
    <PasswordPage title="登录" error={error()} submit="登录">
      <PasswordField name="password" label="密码" autocomplete="current-password" />
    </PasswordPage>
  );
}
