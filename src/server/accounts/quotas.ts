import type { accounts } from "../db/schema";

type Account = Pick<typeof accounts.$inferSelect, "name" | "status" | "quota">;

/** 一个平台的每个 API key 今天剩余的额度。几个账户共用一个 key 时，以最近读到的为准。 */
export function listQuotas(accounts: readonly Account[], now: Date) {
  // 停用或失效的账户不再更新，它的 key 可能已经不用了。
  const readings = accounts.flatMap(({ name, status, quota }) =>
    status === "active" && quota ? [{ name, quota }] : [],
  );
  return [...Map.groupBy(readings, ({ quota }) => quota.keyId)].map(([id, sharing]) => {
    const { quota } = sharing.reduce((a, b) => (b.quota.readAt > a.quota.readAt ? b : a));
    return {
      id,
      names: sharing.map(({ name }) => name),
      limit: quota.limit,
      /** 读到之后已经重置时为空，因为还不知道新的剩余。 */
      remaining: new Date(quota.resetsAt) > now ? quota.remaining : undefined,
    };
  });
}

export type QuotaView = ReturnType<typeof listQuotas>[number];
