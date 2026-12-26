import { createFileRoute } from "@tanstack/solid-router";
import { z } from "zod";
import { handleSetup } from "~/server/auth/handlers";
import { MIN_PASSWORD_LENGTH } from "~/server/auth/rules";
import { getDb } from "~/server/db/client";
import { PasswordField, PasswordPage } from "~/ui/password-page";

const errors = {
  short: `密码至少 ${MIN_PASSWORD_LENGTH} 位。`,
  mismatch: "两次输入的密码不一致。",
};

export const Route = createFileRoute("/setup")({
  validateSearch: z.object({
    error: z.enum(["short", "mismatch"]).optional().catch(undefined),
  }),
  server: {
    handlers: { POST: ({ request }) => handleSetup(getDb(), request) },
  },
  component: SetupPage,
});

function SetupPage() {
  const search = Route.useSearch();
  const error = () => {
    const code = search().error;
    return code && errors[code];
  };
  return (
    <PasswordPage
      title="设置密码"
      message="这个密码用来登录 Tickfolio，以后可以在设置里修改。"
      error={error()}
      submit="保存并进入"
    >
      <PasswordField
        name="password"
        label="密码"
        autocomplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
      />
      <PasswordField name="confirm" label="再输一次" autocomplete="new-password" />
    </PasswordPage>
  );
}
