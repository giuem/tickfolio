import { and, eq, sql, sum } from "drizzle-orm";
import { toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, dailyValues } from "../db/schema";
import { Decimal } from "../decimal";
import { MarketData } from "./market-data";

const TOLERANCE = 0.01;
/** 相差不到 1 美元时不提醒，小账户的零头很容易超过 1%。 */
const NEGLIGIBLE = 1;

/** 刚更新完时，用平台自己给出的总资产核对，发现漏掉的子账户。 */
export async function reconcile(db: Database, accountId: number) {
  const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!account?.reportedTotal || !account.reportedCurrency) return;
  const today = toDay(new Date());
  const [row] = await db
    .select({ value: sum(dailyValues.value) })
    .from(dailyValues)
    .where(
      and(
        eq(dailyValues.accountId, accountId),
        eq(dailyValues.date, today),
        eq(dailyValues.currency, "USD"),
      ),
    );
  const market = await db.transaction((tx) => MarketData.load(tx, [], today, today));
  const total = new Decimal(account.reportedTotal);
  const reported = market.convert(total, account.reportedCurrency, today)?.USD;
  if (!reported) return;
  const computed = new Decimal(row?.value ?? 0);
  const difference = computed.minus(reported).abs();
  if (difference.lte(NEGLIGIBLE) || difference.lte(reported.abs().times(TOLERANCE))) return;
  const warning = `平台显示的总资产是 $${reported.toFixed(0)}，这里算出 $${computed.toFixed(0)}，可能有子账户或资产没有统计到。`;
  console.warn(`账户 ${accountId} 的总额和平台不一致`, warning);
  await db
    .update(accounts)
    .set({ warnings: sql`${accounts.warnings} || ${JSON.stringify([warning])}::jsonb` })
    .where(eq(accounts.id, accountId));
}
