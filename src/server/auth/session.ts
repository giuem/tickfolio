import { createHash, randomBytes } from "node:crypto";
import { eq, lte, ne, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { owner, sessions } from "../db/schema";

const COOKIE = "tickfolio_session";
const LIFETIME_SECONDS = 90 * 24 * 60 * 60;

/** 会话和 key 都只存哈希，数据库泄露时不能直接拿来用。 */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function readToken(request: Request) {
  const cookies = request.headers.get("cookie")?.split(/; */) ?? [];
  return cookies.find((cookie) => cookie.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
}

function serializeCookie(request: Request, token: string, maxAge: number) {
  // TLS 通常在反向代理上结束，应用自己收到的是 HTTP。
  const https =
    new URL(request.url).protocol === "https:" ||
    request.headers.get("x-forwarded-proto") === "https";
  const attributes = [`${COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  attributes.push(`Max-Age=${maxAge}`);
  if (https) attributes.push("Secure");
  return attributes.join("; ");
}

/** 新建会话，返回要写入响应的 Cookie。 */
export async function startSession(db: Database, request: Request) {
  const token = randomBytes(32).toString("base64url");
  await db.delete(sessions).where(lte(sessions.expiresAt, new Date()));
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + LIFETIME_SECONDS * 1000),
  });
  return serializeCookie(request, token, LIFETIME_SECONDS);
}

export async function endSession(db: Database, request: Request) {
  const token = readToken(request);
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  return serializeCookie(request, "", 0);
}

/** 只保留发出这次请求的会话。 */
export async function endOtherSessions(db: Pick<Database, "delete">, request: Request) {
  await db.delete(sessions).where(ne(sessions.tokenHash, hashToken(readToken(request) ?? "")));
}

export type AuthState = "setup_required" | "signed_out" | "signed_in";

export async function getAuthState(db: Database, request: Request): Promise<AuthState> {
  const tokenHash = hashToken(readToken(request) ?? "");
  const { rows } = await db.execute<{ initialized: boolean; signed_in: boolean }>(sql`
    select
      exists (select from ${owner}) as initialized,
      exists (
        select from ${sessions}
        where ${sessions.tokenHash} = ${tokenHash} and ${sessions.expiresAt} > now()
      ) as signed_in
  `);
  const row = rows[0]!;
  if (!row.initialized) return "setup_required";
  return row.signed_in ? "signed_in" : "signed_out";
}
