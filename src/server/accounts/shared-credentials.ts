import { and, asc, eq, isNotNull } from "drizzle-orm";
import { accounts } from "../db/schema";
import type { PositionProvider } from "../providers/types";
import { itemOf } from "./account-item";
import { decryptCredentials, encryptCredentials } from "./credentials";
import type { SyncDeps } from "./sync";

type Fields = Record<string, unknown>;

/**
 * 把一个平台所有账户共用的凭证（例如 Zerion API key）一起换掉，各自的钱包地址不变。
 * 先用新的试查一个账户，不能用时抛错，一个都不改。返回换了几个。
 */
export async function replaceSharedCredentials(
  { db, key, fetch, signal }: SyncDeps,
  provider: PositionProvider,
  input: Fields,
) {
  const { auth } = provider;
  const item = itemOf(provider);
  if (auth.type !== "fields" || !item) throw new Error(`${provider.name}的账户没有共用的凭证`);
  const replace = (encrypted: string) => {
    const saved = decryptCredentials(encrypted, key) as Fields;
    return auth.schema.parse({ ...saved, ...input, [item.name]: saved[item.name] });
  };
  const owned = and(eq(accounts.providerId, provider.id), isNotNull(accounts.credentials));
  const [sample] = await db.select().from(accounts).where(owned).orderBy(asc(accounts.id)).limit(1);
  if (!sample) return 0;
  const { quota } = await provider.fetchPositions({
    credentials: replace(sample.credentials!),
    fetch,
    signal: signal ?? new AbortController().signal,
    now: new Date(),
  });
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(accounts)
      .where(owned)
      .orderBy(asc(accounts.id))
      .for("update");
    for (const { id, credentials, status, lastError } of rows) {
      // 失效和被限流都是旧 key 的问题，换好后马上更新一次。停用的保持停用。
      const isBroken = status === "reauth_required" || (status === "active" && lastError !== null);
      await tx
        .update(accounts)
        .set({
          credentials: encryptCredentials(replace(credentials!), key),
          quota: quota ?? null,
          ...(isBroken && {
            status: "active" as const,
            failureCount: 0,
            blockedUntil: null,
            nextSyncAt: new Date(),
          }),
        })
        .where(eq(accounts.id, id));
    }
    return rows.length;
  });
}
