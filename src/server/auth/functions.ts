import { createServerFn } from "@tanstack/solid-start";
import { getRequest } from "@tanstack/solid-start/server";
import { z } from "zod";
import { getDb } from "../db/client";
import { handleChangePassword } from "./handlers";
import { LoginLimiter } from "./limiter";

/** 和登录分开计数，别人在登录页输错时，不影响已登录的人修改密码。 */
const limiter = new LoginLimiter();

export const changePassword = createServerFn({ method: "POST" })
  .validator(z.object({ current: z.string(), next: z.string() }))
  .handler(({ data }) => handleChangePassword(getDb(), limiter, getRequest(), data));
