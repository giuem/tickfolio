import { z } from "zod";
import type { Database } from "../db/client";
import { owner } from "../db/schema";
import { LoginLimiter } from "./limiter";
import { hashPassword, verifyPassword } from "./password";
import { MIN_PASSWORD_LENGTH } from "./rules";
import { endSession, startSession } from "./session";

const setupForm = z.object({ password: z.string().min(MIN_PASSWORD_LENGTH), confirm: z.string() });
const loginForm = z.object({ password: z.string() });

async function readForm<T>(request: Request, schema: z.ZodType<T>) {
  const form = await request.formData().catch(() => new FormData());
  return schema.safeParse(Object.fromEntries(form));
}

/** 表单提交后总是跳转，刷新页面不会重复提交。 */
function redirectTo(location: string, cookie?: string) {
  const headers = new Headers({ location });
  if (cookie) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export async function handleSetup(db: Database, request: Request) {
  const { data } = await readForm(request, setupForm);
  if (!data) return redirectTo("/setup?error=short");
  if (data.password !== data.confirm) return redirectTo("/setup?error=mismatch");
  const created = await db
    .insert(owner)
    .values({ passwordHash: await hashPassword(data.password) })
    .onConflictDoNothing()
    .returning();
  if (created.length === 0) return redirectTo("/login");
  return redirectTo("/", await startSession(db, request));
}

export async function handleLogin(db: Database, limiter: LoginLimiter, request: Request) {
  const wait = limiter.begin();
  if (wait > 0) return redirectTo(`/login?wait=${wait}`);
  const { data } = await readForm(request, loginForm);
  const [stored] = await db.select().from(owner);
  if (!data || !stored || !(await verifyPassword(data.password, stored.passwordHash))) {
    return redirectTo("/login?error=wrong");
  }
  limiter.succeed();
  return redirectTo("/", await startSession(db, request));
}

export async function handleLogout(db: Database, request: Request) {
  return redirectTo("/login", await endSession(db, request));
}
