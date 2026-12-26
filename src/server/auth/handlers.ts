import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { owner } from "../db/schema";
import { LoginLimiter } from "./limiter";
import { hashPassword, verifyPassword } from "./password";
import { MIN_PASSWORD_LENGTH } from "./rules";
import { endOtherSessions, endSession, startSession } from "./session";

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

/** 修改后，其他设备上的登录全部失效，当前设备保持登录。 */
export async function handleChangePassword(
  db: Database,
  limiter: LoginLimiter,
  request: Request,
  { current, next }: { current: string; next: string },
): Promise<{ error?: string }> {
  if (next.length < MIN_PASSWORD_LENGTH) {
    return { error: `新密码至少 ${MIN_PASSWORD_LENGTH} 位。` };
  }
  const wait = limiter.begin();
  if (wait > 0) return { error: `输错次数过多，请 ${wait} 秒后再试。` };
  const [stored] = await db.select().from(owner);
  if (!stored || !(await verifyPassword(current, stored.passwordHash))) {
    return { error: "当前密码不对。" };
  }
  limiter.succeed();
  const passwordHash = await hashPassword(next);
  return db.transaction(async (tx) => {
    // 验证之后密码又被别处改掉时，不能覆盖。
    const updated = await tx
      .update(owner)
      .set({ passwordHash })
      .where(eq(owner.passwordHash, stored.passwordHash))
      .returning();
    if (updated.length === 0) return { error: "密码刚刚在别处改过，请重新填写。" };
    await endOtherSessions(tx, request);
    return {};
  });
}
