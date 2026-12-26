import { createHash } from "node:crypto";
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { passkeys } from "../db/schema";
import { startSession } from "./session";

export type { RegistrationResponseJSON };

/** 从弹出系统窗口到完成验证的时间，包括用手机扫码。 */
const LIFETIME = 5 * 60_000;
const MAX_CHALLENGES = 1000;

/** 已经发给浏览器、还没有用过的随机数。每个只能用一次，所以截获的响应不能重放。 */
export class Challenges {
  /** 有效期都一样，所以先加入的先过期。 */
  #expiresAt = new Map<string, number>();

  add(challenge: string, now = Date.now()) {
    for (const [old, expiresAt] of this.#expiresAt) {
      // 没有登录也能请求，所以限制个数，避免占满内存。
      if (expiresAt > now && this.#expiresAt.size < MAX_CHALLENGES) break;
      this.#expiresAt.delete(old);
    }
    this.#expiresAt.set(challenge, now + LIFETIME);
  }

  /** 有效时返回 true，之后不能再用。 */
  use(challenge: string, now = Date.now()) {
    const expiresAt = this.#expiresAt.get(challenge);
    this.#expiresAt.delete(challenge);
    return expiresAt !== undefined && expiresAt > now;
  }
}

/**
 * 浏览器实际打开的地址。passkey 由浏览器绑定到这个地址，和 APP_URL、反向代理无关，所以不用 publicOrigin。
 * 只用在 POST 请求上，GET 请求没有 Origin。
 */
function browserOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return origin && URL.canParse(origin) ? origin : undefined;
}

const domainOf = (origin: string) => new URL(origin).hostname;

const NO_ORIGIN = "浏览器没有说明当前地址，不能使用 passkey。";
const REJECTED = "passkey 验证没有通过，请重试。";

export const listPasskeys = (db: Database) =>
  db
    .select({
      id: passkeys.id,
      name: passkeys.name,
      origin: passkeys.origin,
      createdAt: passkeys.createdAt,
      lastUsedAt: passkeys.lastUsedAt,
    })
    .from(passkeys)
    .orderBy(asc(passkeys.id));

export const hasPasskeys = async (db: Database) => (await db.$count(passkeys)) > 0;

export async function deletePasskey(db: Database, id: number) {
  await db.delete(passkeys).where(eq(passkeys.id, id));
}

export async function beginRegistration(db: Database, challenges: Challenges, request: Request) {
  const origin = browserOrigin(request);
  if (!origin) return { error: NO_ORIGIN };
  const existing = await db
    .select({ id: passkeys.credentialId })
    .from(passkeys)
    .where(eq(passkeys.origin, origin));
  // 没有用到扩展，而且它的类型不能从 server function 返回。
  const { extensions: _, ...options } = await generateRegistrationOptions({
    rpName: "Tickfolio",
    rpID: domainOf(origin),
    userName: "Tickfolio",
    // 同一个地址用固定的编号，在这里删除后重新添加时，设备上旧的会被替换，不会留下两个。
    userID: new Uint8Array(createHash("sha256").update(origin).digest()),
    timeout: LIFETIME,
    excludeCredentials: existing,
    // 登录时不用先输入用户名，而且只用 passkey 就能登录，所以设备必须验证指纹、面容或密码。
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  challenges.add(options.challenge);
  return { options };
}

export async function finishRegistration(
  db: Database,
  challenges: Challenges,
  request: Request,
  { name, response }: { name: string; response: RegistrationResponseJSON },
): Promise<{ error?: string }> {
  const origin = browserOrigin(request);
  if (!origin) return { error: NO_ORIGIN };
  // 内容不对时会抛出错误，不只是返回 verified: false。
  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: (challenge) => challenges.use(challenge),
    expectedOrigin: origin,
    expectedRPID: domainOf(origin),
  }).catch(() => undefined);
  if (!result?.verified) return { error: REJECTED };
  const { id, publicKey, counter } = result.registrationInfo.credential;
  await db.insert(passkeys).values({
    name,
    origin,
    credentialId: id,
    publicKey: Buffer.from(publicKey).toString("base64url"),
    counter,
  });
  return {};
}

const refuse = (error: string) => Response.json({ error }, { status: 400 });

export async function handlePasskeyOptions(
  db: Database,
  challenges: Challenges,
  request: Request,
): Promise<Response> {
  const origin = browserOrigin(request);
  if (!origin) return refuse(NO_ORIGIN);
  if ((await db.$count(passkeys, eq(passkeys.origin, origin))) === 0) {
    return refuse("在这个地址还没有添加过 passkey，请用密码登录。");
  }
  const options = await generateAuthenticationOptions({
    rpID: domainOf(origin),
    timeout: LIFETIME,
    userVerification: "required",
  });
  challenges.add(options.challenge);
  return Response.json({ options });
}

const loginResponse = z.looseObject({ id: z.string() });

/** 不限制次数：签名猜不出来，密码输错太多次要等待时，也能用 passkey 登录。 */
export async function handlePasskeyLogin(
  db: Database,
  challenges: Challenges,
  request: Request,
): Promise<Response> {
  const { data } = loginResponse.safeParse(await request.json().catch(() => undefined));
  if (!data) return refuse(REJECTED);
  const [passkey] = await db.select().from(passkeys).where(eq(passkeys.credentialId, data.id));
  if (!passkey) return refuse("这个 passkey 已经在设置里删除，请用密码登录。");
  const result = await verifyAuthenticationResponse({
    // 其余字段由 verifyAuthenticationResponse 检查，不对时抛出错误。
    response: data as unknown as AuthenticationResponseJSON,
    expectedChallenge: (challenge) => challenges.use(challenge),
    // 用添加时记下的地址，不用这次请求的，请求头可以伪造。
    expectedOrigin: passkey.origin,
    expectedRPID: domainOf(passkey.origin),
    credential: {
      id: passkey.credentialId,
      publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
      counter: passkey.counter,
    },
  }).catch(() => undefined);
  if (!result?.verified) return refuse(REJECTED);
  await db
    .update(passkeys)
    .set({ counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() })
    .where(eq(passkeys.id, passkey.id));
  return Response.json({}, { headers: { "set-cookie": await startSession(db, request) } });
}
