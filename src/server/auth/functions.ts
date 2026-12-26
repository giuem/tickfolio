import { createServerFn } from "@tanstack/solid-start";
import { getRequest } from "@tanstack/solid-start/server";
import { z } from "zod";
import { getDb } from "../db/client";
import { handleChangePassword } from "./handlers";
import { LoginLimiter } from "./limiter";
import {
  beginRegistration,
  Challenges,
  deletePasskey,
  finishRegistration,
  hasPasskeys,
  listPasskeys,
  type RegistrationResponseJSON,
} from "./passkeys";

/** 和登录分开计数，别人在登录页输错时，不影响已登录的人修改密码。 */
const limiter = new LoginLimiter();

export const changePassword = createServerFn({ method: "POST" })
  .validator(z.object({ current: z.string(), next: z.string() }))
  .handler(({ data }) => handleChangePassword(getDb(), limiter, getRequest(), data));

const registrations = new Challenges();

/** 登录页用来决定显不显示 passkey 按钮。 */
export const loadHasPasskeys = createServerFn().handler(() => hasPasskeys(getDb()));

export const loadPasskeys = createServerFn().handler(async () => ({
  now: new Date().toISOString(),
  passkeys: (await listPasskeys(getDb())).map(({ createdAt, lastUsedAt, ...passkey }) => ({
    ...passkey,
    createdAt: createdAt.toISOString(),
    lastUsedAt: lastUsedAt?.toISOString(),
  })),
}));

export type Passkey = Awaited<ReturnType<typeof loadPasskeys>>["passkeys"][number];

export const startPasskey = createServerFn({ method: "POST" }).handler(() =>
  beginRegistration(getDb(), registrations, getRequest()),
);

export const savePasskey = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().trim().min(1).max(50),
      // 内容由 finishRegistration 检查。
      response: z.custom<RegistrationResponseJSON>((value) => typeof value === "object"),
    }),
  )
  .handler(({ data }) => finishRegistration(getDb(), registrations, getRequest(), data));

export const removePasskey = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(({ data }) => deletePasskey(getDb(), data.id));
