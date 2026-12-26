import { and, desc, eq, max, sum } from "drizzle-orm";
import { toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, dailyValues, instruments, positions, prices, snapshots } from "../db/schema";
import { formatMoney } from "../../ui/format";
import { Decimal } from "../decimal";
import { openedAt } from "../prices/sessions";
import { MarketData } from "./market-data";

const TOLERANCE = 0.01;
/** 相差不到 1 美元时不提醒，小账户的零头很容易超过 1%。 */
const NEGLIGIBLE = 1;
const MISMATCH = "平台显示的总资产是";

const dollars = (value: Decimal) =>
  formatMoney(value.toString(), { currency: "USD", hidden: false });

/** 刚更新完时，用平台自己给出的总资产核对，发现漏掉的子账户。 */
export async function reconcile(db: Database, accountId: number) {
  const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!account?.reportedTotal || !account.reportedCurrency) return;
  const [snapshot] = await db
    .select()
    .from(snapshots)
    .where(eq(snapshots.accountId, accountId))
    .orderBy(desc(snapshots.takenAt), desc(snapshots.id))
    .limit(1);
  if (!snapshot) return;
  // 日终报表的总资产是当时的，之后行情已经变了，所以用同一份报表里的金额核对。
  const isReport = account.lastSuccessAt !== null && snapshot.takenAt < account.lastSuccessAt;
  const day = toDay(isReport ? snapshot.takenAt : new Date());
  const { reportedCurrency } = account;
  const market = await db.transaction((tx) =>
    MarketData.load(tx, [], day, day, [reportedCurrency]),
  );
  const total = new Decimal(account.reportedTotal);
  const reported = market.convert({ amount: total, currency: reportedCurrency }, day, "USD");
  if (!reported) return;
  const computed = isReport
    ? await valueOfReport(db, snapshot)
    : await valueOfDay(db, accountId, day);
  const difference = computed.minus(reported).abs();
  // 连续核对几次时，只保留最后一次的结果。
  const warnings = account.warnings.filter((warning) => !warning.startsWith(MISMATCH));
  const isOff = difference.gt(NEGLIGIBLE) && difference.gt(reported.abs().times(TOLERANCE));
  if (isOff && (isReport || (await isComparable(db, snapshot.id)))) {
    const warning = `${MISMATCH} ${dollars(reported)}，这里算出 ${dollars(computed)}，可能有子账户或资产没有统计到。`;
    console.warn(`账户 ${accountId} 的总额和平台不一致`, warning);
    warnings.push(warning);
  }
  await db.update(accounts).set({ warnings }).where(eq(accounts.id, accountId));
}

/**
 * 美股在盘前、盘后、夜盘和周末也有成交，长桥的总资产按这些价格算，这里用的是收盘价，不能比。
 * 所以持有美股时只在常规交易时段核对。节假日没有当天的价格，也不核对。
 */
async function isComparable(db: Database, snapshotId: number) {
  const [held] = await db
    .select({ id: max(instruments.id), pricedAt: max(prices.asOf) })
    .from(positions)
    .innerJoin(instruments, eq(instruments.id, positions.instrumentId))
    .leftJoin(prices, and(eq(prices.instrumentId, instruments.id), eq(prices.isLatest, true)))
    .where(
      and(
        eq(positions.snapshotId, snapshotId),
        eq(instruments.kind, "stock"),
        eq(instruments.market, "US"),
      ),
    );
  if (!held?.id) return true;
  const open = openedAt("US", new Date());
  return open !== undefined && held.pricedAt !== null && held.pricedAt >= open;
}

async function valueOfDay(db: Database, accountId: number, day: string) {
  const [row] = await db
    .select({ value: sum(dailyValues.value) })
    .from(dailyValues)
    .where(
      and(
        eq(dailyValues.accountId, accountId),
        eq(dailyValues.date, day),
        eq(dailyValues.currency, "USD"),
      ),
    );
  return new Decimal(row?.value ?? 0);
}

async function valueOfReport(db: Database, { id, takenAt }: typeof snapshots.$inferSelect) {
  const held = await db.select().from(positions).where(eq(positions.snapshotId, id));
  const ids = held.map((position) => position.instrumentId);
  const day = toDay(takenAt);
  const market = await db.transaction((tx) =>
    MarketData.load(
      tx,
      ids,
      day,
      day,
      held.map((position) => position.amountCurrency),
    ),
  );
  return held.reduce((total, { instrumentId, quantity, amount, amountCurrency }) => {
    // 报表给出单价的资产有金额，现金只有数量。
    const holding =
      amount === null
        ? { instrumentId, quantity: new Decimal(quantity!), amount, amountCurrency }
        : { instrumentId, quantity: null, amount: new Decimal(amount), amountCurrency };
    return total.plus(market.value(holding, takenAt, day, "USD") ?? 0);
  }, new Decimal(0));
}
