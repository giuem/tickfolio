import { and, asc, eq, max, ne } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { syncInterval } from "../accounts/schedule";
import { accounts, prices } from "../db/schema";
import type { PositionProvider } from "../providers/types";

/** 手动录入的账户不会自动更新。 */
const MANUAL = "manual";
/** 超过这么多个更新周期没有成功，就算过期。 */
const MISSED_CYCLES = 2;

type Account = typeof accounts.$inferSelect;

function problemOf(account: Account, provider: PositionProvider, now: Date) {
  if (account.status === "reauth_required") return "需要重新连接";
  if (account.lastError !== null) return "更新失败";
  const interval = syncInterval(account.schedule, provider.schedule);
  const last = account.lastSuccessAt ?? account.createdAt;
  const overdue = interval && now.getTime() - last.getTime() > MISSED_CYCLES * interval;
  return overdue ? "很久没有更新" : undefined;
}

/** 最近一次拿到新数据的时间，以及哪些账户的数据过期了。 */
export async function getFreshness(
  tx: Transaction,
  findProvider: (id: string) => PositionProvider,
  now: Date,
) {
  const [synced] = await tx.select({ at: max(accounts.lastSuccessAt) }).from(accounts);
  const [priced] = await tx
    .select({ at: max(prices.asOf) })
    .from(prices)
    .where(eq(prices.isLatest, true));
  const latest = Math.max(synced?.at?.getTime() ?? 0, priced?.at?.getTime() ?? 0);
  const rows = await tx
    .select()
    .from(accounts)
    // 停用是用户自己的选择，也不提醒。
    .where(and(ne(accounts.providerId, MANUAL), ne(accounts.status, "disabled")))
    .orderBy(asc(accounts.id));
  return {
    updatedAt: latest > 0 ? new Date(latest).toISOString() : null,
    stale: rows.flatMap((account) => {
      const problem = problemOf(account, findProvider(account.providerId), now);
      return problem ? [{ name: account.name, problem }] : [];
    }),
  };
}
