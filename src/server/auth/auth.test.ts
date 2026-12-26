import { expect, test, vi } from "vite-plus/test";
import { createTestDb } from "../db/testing";
import { sessions } from "../db/schema";
import { checkAccess } from "./guard";
import { handleChangePassword, handleLogin, handleLogout, handleSetup } from "./handlers";
import { LoginLimiter } from "./limiter";
import { getAuthState } from "./session";

// 正式的强度每次要算几百毫秒。这里测的是登录流程，用最低强度。正式强度由 scripts/check-login.sh 在镜像里验证。
vi.mock("node:crypto", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:crypto")>();
  const argon2: typeof original.argon2 = (algorithm, parameters, callback) =>
    original.argon2(algorithm, { ...parameters, memory: 8, passes: 1 }, callback);
  return { ...original, argon2 };
});

const PASSWORD = "correct-horse";

function post(fields: Record<string, string>, headers: Record<string, string> = {}) {
  return new Request("http://localhost/form", {
    method: "POST",
    body: new URLSearchParams(fields),
    headers,
  });
}

const setup = (password = PASSWORD, confirm = password) => post({ password, confirm });

/** 模拟浏览器带上响应里的 Cookie 再次访问。 */
function visitWith(response: Response) {
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
  return new Request("http://localhost/", { headers: { cookie } });
}

test("设置密码后直接登录，退出后会话失效", async () => {
  const db = await createTestDb();
  const anonymous = new Request("http://localhost/");
  expect(await getAuthState(db, anonymous)).toBe("setup_required");

  const response = await handleSetup(db, setup());
  expect(response.headers.get("location")).toBe("/");
  expect(await getAuthState(db, visitWith(response))).toBe("signed_in");
  expect(await getAuthState(db, anonymous)).toBe("signed_out");

  await handleLogout(db, visitWith(response));
  expect(await getAuthState(db, visitWith(response))).toBe("signed_out");
});

test("已有密码时，再次设置不生效，也不会登录", async () => {
  const db = await createTestDb();
  await handleSetup(db, setup());
  const response = await handleSetup(db, setup("another-password"));
  expect(response.headers.get("location")).toBe("/login");
  expect(response.headers.has("set-cookie")).toBe(false);
  const login = await handleLogin(db, new LoginLimiter(), post({ password: PASSWORD }));
  expect(login.headers.get("location")).toBe("/");
});

test("同时提交两次设置，只有一次成功", async () => {
  const db = await createTestDb();
  const responses = await Promise.all([
    handleSetup(db, setup("first-password")),
    handleSetup(db, setup("second-password")),
  ]);
  expect(new Set(responses.map((r) => r.headers.get("location")))).toEqual(
    new Set(["/", "/login"]),
  );
});

test("密码太短或两次不一致时不保存", async () => {
  const db = await createTestDb();
  const short = await handleSetup(db, setup("1234567"));
  expect(short.headers.get("location")).toBe("/setup?error=short");
  const mismatch = await handleSetup(db, setup(PASSWORD, "different-one"));
  expect(mismatch.headers.get("location")).toBe("/setup?error=mismatch");
  expect(await getAuthState(db, new Request("http://localhost/"))).toBe("setup_required");
});

test("修改密码后，新密码生效，只有当前设备保持登录", async () => {
  const db = await createTestDb();
  const here = visitWith(await handleSetup(db, setup()));
  const elsewhere = visitWith(
    await handleLogin(db, new LoginLimiter(), post({ password: PASSWORD })),
  );
  const next = "battery-staple";
  expect(
    await handleChangePassword(db, new LoginLimiter(), here, { current: PASSWORD, next }),
  ).toEqual({});
  expect(await getAuthState(db, here)).toBe("signed_in");
  expect(await getAuthState(db, elsewhere)).toBe("signed_out");
  const login = async (password: string) =>
    (await handleLogin(db, new LoginLimiter(), post({ password }))).headers.get("location");
  expect(await login(PASSWORD)).toBe("/login?error=wrong");
  expect(await login(next)).toBe("/");
});

test("当前密码不对或新密码太短时不修改，连续输错要等待", async () => {
  const db = await createTestDb();
  const here = visitWith(await handleSetup(db, setup()));
  const elsewhere = visitWith(
    await handleLogin(db, new LoginLimiter(), post({ password: PASSWORD })),
  );
  const limiter = new LoginLimiter();
  const change = (current: string, next: string) =>
    handleChangePassword(db, limiter, here, { current, next });
  expect(await change(PASSWORD, "1234567")).toEqual({ error: "新密码至少 8 位。" });
  for (let i = 0; i < 5; i += 1) {
    expect(await change("wrong", "battery-staple")).toEqual({ error: "当前密码不对。" });
  }
  expect(await change(PASSWORD, "battery-staple")).toEqual({
    error: "输错次数过多，请 30 秒后再试。",
  });
  expect(await getAuthState(db, elsewhere)).toBe("signed_in");
  const login = await handleLogin(db, new LoginLimiter(), post({ password: PASSWORD }));
  expect(login.headers.get("location")).toBe("/");
});

test("同时修改两次密码，只有一次成功", async () => {
  const db = await createTestDb();
  const here = visitWith(await handleSetup(db, setup()));
  const results = await Promise.all(
    ["first-password", "second-password"].map((next) =>
      handleChangePassword(db, new LoginLimiter(), here, { current: PASSWORD, next }),
    ),
  );
  expect(results.filter(({ error }) => error === undefined)).toHaveLength(1);
});

test("过期的会话不能使用", async () => {
  const db = await createTestDb();
  const response = await handleSetup(db, setup());
  await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
  expect(await getAuthState(db, visitWith(response))).toBe("signed_out");
});

test("数据库里不保存 Cookie 原文", async () => {
  const db = await createTestDb();
  const response = await handleSetup(db, setup());
  const token = /tickfolio_session=([^;]+)/.exec(response.headers.get("set-cookie")!)![1]!;
  const [session] = await db.select().from(sessions);
  expect(session!.tokenHash).not.toContain(token);
});

test("Cookie 只在 HTTPS 下加 Secure", async () => {
  const db = await createTestDb();
  const plain = await handleSetup(db, setup());
  expect(plain.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax/);
  expect(plain.headers.get("set-cookie")).not.toMatch(/Secure/);
  const behindProxy = await handleLogin(
    db,
    new LoginLimiter(),
    post({ password: PASSWORD }, { "x-forwarded-proto": "https" }),
  );
  expect(behindProxy.headers.get("set-cookie")).toMatch(/; Secure/);
});

test("连续输错 5 次后要等待，等待期间正确密码也不接受", async () => {
  const db = await createTestDb();
  await handleSetup(db, setup());
  const limiter = new LoginLimiter();
  for (let i = 0; i < 5; i += 1) {
    const response = await handleLogin(db, limiter, post({ password: "wrong" }));
    expect(response.headers.get("location")).toBe("/login?error=wrong");
  }
  const blocked = await handleLogin(db, limiter, post({ password: PASSWORD }));
  expect(blocked.headers.get("location")).toBe("/login?wait=30");
});

test("并发输错也算次数", async () => {
  const db = await createTestDb();
  await handleSetup(db, setup());
  const limiter = new LoginLimiter();
  const responses = await Promise.all(
    Array.from({ length: 10 }, () => handleLogin(db, limiter, post({ password: "wrong" }))),
  );
  const checked = responses.filter((r) => r.headers.get("location") === "/login?error=wrong");
  expect(checked).toHaveLength(5);
});

test("等待时间逐次翻倍，最长 15 分钟，登录成功后清零", () => {
  const limiter = new LoginLimiter();
  let now = 0;
  for (let i = 0; i < 5; i += 1) limiter.begin(now);
  const waits: number[] = [];
  for (let i = 0; i < 7; i += 1) {
    const wait = limiter.begin(now);
    waits.push(wait);
    now += wait * 1000;
    limiter.begin(now);
  }
  expect(waits).toEqual([30, 60, 120, 240, 480, 900, 900]);
  now += 900_000;
  limiter.begin(now);
  limiter.succeed();
  expect(limiter.begin(now)).toBe(0);
});

test("未登录时只开放一个页面和 passkey 登录，其余都拒绝", () => {
  const location = (response: Response | undefined) => response?.headers.get("location");
  const page = (pathname: string) => ({ pathname, isPage: true });
  expect(checkAccess(page("/setup"), "setup_required")).toBeUndefined();
  expect(location(checkAccess(page("/login"), "setup_required"))).toBe("/setup");
  expect(checkAccess(page("/login"), "signed_out")).toBeUndefined();
  for (const pathname of ["/", "/setup", "/holdings", "/login/", "/以后新增的页面"]) {
    expect(location(checkAccess(page(pathname), "signed_out"))).toBe("/login");
  }
  const passkey = { pathname: "/api/passkey/login", isPage: false };
  expect(checkAccess(passkey, "setup_required")?.status).toBe(401);
  expect(checkAccess(passkey, "signed_out")).toBeUndefined();
  const call = { pathname: "/_serverFn/abc", isPage: false };
  expect(checkAccess(call, "signed_out")?.status).toBe(401);
  expect(checkAccess(call, "signed_in")).toBeUndefined();
});
