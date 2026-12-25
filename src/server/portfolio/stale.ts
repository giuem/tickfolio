import { and, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays } from "../calendar";
import { accounts, cashFlows, positions, prices, snapshots } from "../db/schema";

/** 早于任何记录的日期，表示从头开始。 */
export const BEGINNING = "1970-01-01";

/** 同一账户的修改和重算排队执行，后开始的能读到先完成的结果。 */
export async function lockAccount(tx: Transaction, accountId: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('recompute'), ${accountId}::int)`);
}

/**
 * 价格和汇率会影响很多账户，写入之前先锁住全部账户。
 * 写快照时也是先锁账户再写价格，顺序相同才不会互相等待。
 */
export async function lockAllAccounts(tx: Transaction) {
  const rows = await tx.select({ id: accounts.id }).from(accounts).orderBy(accounts.id);
  for (const { id } of rows) await lockAccount(tx, id);
}

/**
 * 标记账户要从某天开始重算，由 recomputeStale 接着算。不填 affected 表示全部账户。
 * 和引起变化的修改放在同一个事务里，中途停止也不会漏算。
 * 要先锁住账户，否则正在进行的重算没有读到这次修改，却会把标记改回“已经算完”。
 */
export async function markStale(tx: Transaction, from: string, affected?: SQL) {
  await tx
    .update(accounts)
    .set({ computedThrough: sql`least(${accounts.computedThrough}, ${addDays(from, -1)})` })
    .where(affected);
}

/** 价格从某天开始有变化，标记持有过或转入转出过这个资产的账户。 */
export async function markPriceChange(tx: Transaction, instrumentId: number, from: string) {
  // 在这之前没有价格时，更早的日子用的也是这条价格。
  const [earlier] = await tx
    .select({ date: prices.date })
    .from(prices)
    .where(
      and(eq(prices.instrumentId, instrumentId), eq(prices.isLatest, false), lt(prices.date, from)),
    )
    .limit(1);
  const holders = tx
    .select({ accountId: snapshots.accountId })
    .from(positions)
    .innerJoin(snapshots, eq(snapshots.id, positions.snapshotId))
    .where(eq(positions.instrumentId, instrumentId))
    .union(
      tx
        .select({ accountId: cashFlows.accountId })
        .from(cashFlows)
        .where(eq(cashFlows.instrumentId, instrumentId)),
    );
  await markStale(tx, earlier ? from : BEGINNING, inArray(accounts.id, holders));
}
