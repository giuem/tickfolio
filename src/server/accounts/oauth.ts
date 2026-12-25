import { createHash, randomBytes } from "node:crypto";
import { eq, lte } from "drizzle-orm";
import { type accounts, oauthRequests } from "../db/schema";
import { type ProviderError, toProviderError } from "../providers/errors";
import type { PositionProvider } from "../providers/types";
import { decryptCredentials, encryptCredentials } from "./credentials";
import {
  connectAccount,
  DuplicateError,
  findAccount,
  reconnectAccount,
  type SyncDeps,
} from "./sync";

/** 留出登录平台、收验证码的时间。 */
const LIFETIME = 30 * 60_000;

const hashState = (state: string) => createHash("sha256").update(state).digest("hex");

type NewAccount = {
  provider: string;
  name: string;
  schedule?: (typeof accounts.$inferSelect)["schedule"];
  recordCashFlows?: boolean;
  accountId?: undefined;
};
/** 重新授权已有的账户，历史数据不变。 */
type ExistingAccount = { accountId: number };

function oauthOf(provider: PositionProvider) {
  if (provider.auth.type !== "oauth") throw new Error(`${provider.name}不使用 OAuth`);
  return provider.auth;
}

/** 返回要跳转到的授权地址。origin 用 publicOrigin 取得。 */
export async function startOAuth(
  deps: SyncDeps,
  request: { origin: string } & (NewAccount | ExistingAccount),
) {
  const { db, key, fetch } = deps;
  const { providerId, ...target } =
    request.accountId === undefined
      ? {
          providerId: request.provider,
          name: request.name,
          schedule: request.schedule,
          recordCashFlows: request.recordCashFlows,
        }
      : {
          providerId: (await findAccount(deps, request.accountId)).providerId,
          accountId: request.accountId,
        };
  const state = randomBytes(32).toString("base64url");
  const redirectUri = new URL("/oauth/callback", request.origin).href;
  const { url, pending } = await oauthOf(deps.findProvider(providerId)).authorize({
    redirectUri,
    state,
    fetch,
  });
  const now = new Date();
  await db.delete(oauthRequests).where(lte(oauthRequests.expiresAt, now));
  await db.insert(oauthRequests).values({
    ...target,
    stateHash: hashState(state),
    providerId,
    redirectUri,
    pending: encryptCredentials(pending, key),
    expiresAt: new Date(now.getTime() + LIFETIME),
  });
  return url;
}

/** denied 是用户拒绝授权，expired 是授权请求已过期或已经用过，duplicate 是账户已经添加过，其余是平台错误的分类。 */
export type OAuthFailure = "denied" | "expired" | "duplicate" | ProviderError["kind"];

/** 处理平台跳转回来的请求。成功时已经保存账户和一份快照。 */
export async function finishOAuth(
  deps: SyncDeps,
  callback: URLSearchParams,
): Promise<{ connected: number } | { error: OAuthFailure }> {
  // 先删除再处理，同一个 state 不会用第二次。
  const [request] = await deps.db
    .delete(oauthRequests)
    .where(eq(oauthRequests.stateHash, hashState(callback.get("state") ?? "")))
    .returning();
  if (!request || request.expiresAt <= new Date()) return { error: "expired" };
  if (callback.get("error") === "access_denied") return { error: "denied" };
  const provider = deps.findProvider(request.providerId);
  try {
    const code = callback.get("code");
    if (!code) throw new Error(`${provider.name}没有完成授权：${callback.get("error")}`);
    const credentials = await oauthOf(provider).exchange({
      code,
      redirectUri: request.redirectUri,
      pending: decryptCredentials(request.pending, deps.key) as Record<string, string>,
      fetch: deps.fetch,
    });
    if (request.accountId !== null) {
      await reconnectAccount(deps, request.accountId, credentials);
      return { connected: request.accountId };
    }
    const { schedule, recordCashFlows } = request;
    const account = { name: request.name!, schedule, recordCashFlows };
    return { connected: await connectAccount(deps, provider, account, credentials) };
  } catch (cause) {
    if (cause instanceof DuplicateError) return { error: "duplicate" };
    const error = toProviderError(cause);
    console.error(`${provider.name}授权失败`, error);
    return { error: error.kind };
  }
}
