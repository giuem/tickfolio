import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { startOfDay, toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, cashFlows, type cashFlowCategory } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import { MarketData } from "./market-data";
import { recomputeAccount, type RecomputeDeps } from "./recompute";

/** 所有出入金，新的在前，按当天的价格和汇率换算。合计包含全部记录，不只是返回的这些。 */
export async function getCashFlows(
  tx: Transaction,
  { currency, limit }: { currency: DisplayCurrency; limit: number },
) {
  const rows = await tx
    .select({
      id: cashFlows.id,
      accountId: cashFlows.accountId,
      accountName: accounts.name,
      date: cashFlows.date,
      occurredAt: cashFlows.occurredAt,
      amount: cashFlows.amount,
      instrumentId: cashFlows.instrumentId,
      source: cashFlows.source,
      category: cashFlows.category,
    })
    .from(cashFlows)
    .innerJoin(accounts, eq(accounts.id, cashFlows.accountId))
    // 归类过、但重算后不再有变化的记录金额为零。
    .where(ne(cashFlows.amount, "0"))
    .orderBy(desc(cashFlows.date), asc(cashFlows.accountId), desc(cashFlows.occurredAt));
  const today = toDay(new Date());
  const ids = [...new Set(rows.map((row) => row.instrumentId))];
  const market = await MarketData.load(tx, ids, rows.at(-1)?.date ?? today, today);

  let deposits = new Decimal(0);
  let withdrawals = new Decimal(0);
  const flows = rows.map((row) => {
    const { accountId, accountName, date, instrumentId, source, category } = row;
    const quantity = new Decimal(row.amount);
    const holding = { instrumentId, quantity, amount: null, amountCurrency: null };
    const value = market.value(holding, row.occurredAt ?? startOfDay(date), date)?.[currency];
    if (value && category === "transfer") {
      if (value.isPositive()) deposits = deposits.plus(value);
      else withdrawals = withdrawals.plus(value);
    }
    return {
      // 自动识别的记录每次重算都会重新生成，id 会变，账户加日期不会。
      key: source === "platform" ? `${row.id}` : `${accountId}/${date}`,
      accountId,
      accountName,
      date,
      /** 没有价格时为空。 */
      amount: value ?? null,
      outgoing: quantity.isNegative(),
      source,
      category,
    };
  });
  return {
    deposits,
    /** 负数。 */
    withdrawals,
    net: deposits.plus(withdrawals),
    count: flows.length,
    flows: flows.slice(0, limit),
  };
}

/**
 * 把自动识别的出入金改记为收益，或者改回来。
 * 归类只决定当天的差额算入金还是算收益，不改变任何一天的资产，所以只重算那一天。
 */
export async function reclassifyCashFlow(
  { db, findProvider }: Pick<RecomputeDeps, "findProvider"> & { db: Database },
  accountId: number,
  date: string,
  category: (typeof cashFlowCategory.enumValues)[number],
) {
  await db.transaction(async (tx) => {
    // 先拿重算用的锁。否则后台正在重算时，两边会互相等对方手里的记录。
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('recompute'), ${accountId}::int)`);
    const changed = await tx
      .update(cashFlows)
      .set({ category })
      .where(
        and(
          eq(cashFlows.accountId, accountId),
          eq(cashFlows.date, date),
          eq(cashFlows.source, "inferred"),
        ),
      )
      .returning({ id: cashFlows.id });
    if (changed.length === 0) throw new Error("只有根据持仓变化识别的记录可以改归类。");
    await recomputeAccount({ db: tx, findProvider }, accountId, { from: date, to: date });
  });
}
