import { and, asc, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import type { Transaction } from "../accounts/snapshots";
import { startOfDay, toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, cashFlowCategory, cashFlows } from "../db/schema";
import { Decimal } from "../decimal";
import { RefusedError } from "../input";
import type { DisplayCurrency, FlowCategory } from "./calculate";
import { contributionsIn, listContributions, rangeOf } from "./invested";
import { MarketData } from "./market-data";
import { recomputeAccount, type RecomputeDeps } from "./recompute";
import { inScope, resolveFilter } from "./scope";
import { lockAccount } from "./stale";
import type { FilterSearch } from "../../ui/account-filter";

export interface CashFlowQuery extends FilterSearch {
  currency: DisplayCurrency;
  /** 从 1 开始。超出范围时返回最后一页。 */
  page: number;
  pageSize: number;
  /** 只看有这个标签的账户，以及录在这个标签上的投入，都包括它的下级。 */
}

/**
 * 手动录入的投入和自动识别的出入金，新的在前，按当天的价格和汇率换算。
 * 不记录出入金的账户只有手动录入的。
 * 合计只算投入和取出的钱，包含全部记录，不只是这一页。
 */
export async function getCashFlows(
  tx: Transaction,
  { currency, page, pageSize, ...requested }: CashFlowQuery,
) {
  const { selection, scope, filter } = await resolveFilter(tx, requested);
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
    .where(
      and(
        ne(cashFlows.amount, "0"),
        eq(accounts.recordCashFlows, true),
        inScope(cashFlows.accountId, scope),
      ),
    )
    // 最后按 id 排，时刻相同的记录顺序才固定，翻页时不会重复或漏掉。
    .orderBy(
      desc(cashFlows.date),
      asc(cashFlows.accountId),
      desc(cashFlows.occurredAt),
      desc(cashFlows.id),
    );
  const today = toDay(new Date());
  const ids = [...new Set(rows.map((row) => row.instrumentId))];
  const market = await MarketData.load(tx, ids, rows.at(-1)?.date ?? today, today, []);

  const recorded = rows.map((row) => {
    const { id, accountId, accountName, date, instrumentId, source, category } = row;
    const quantity = new Decimal(row.amount);
    const holding = { instrumentId, quantity, amount: null, amountCurrency: null };
    return {
      // 自动识别的记录每次重算都会重新生成，id 会变，账户加日期不会。
      key: source === "platform" ? `${id}` : `${accountId}/${date}`,
      target: (source === "platform" ? { id } : { accountId, date }) as FlowTarget,
      place: accountName,
      date,
      /** 没有价格时为空。 */
      amount: market.value(holding, row.occurredAt ?? startOfDay(date), date, currency) ?? null,
      outgoing: quantity.isNegative(),
      source,
      category,
      note: "",
      entry: undefined,
      isCounted: category === "transfer",
    };
  });

  const names = new Map(
    (await tx.select({ id: accounts.id, name: accounts.name }).from(accounts)).map((row) => [
      row.id,
      row.name,
    ]),
  );
  const tagNames = new Map(filter.tags.map(({ id, name }) => [id, name]));
  const placeOf = (accountId: number | null, target: number | null) => {
    if (accountId !== null) return names.get(accountId)!;
    return target === null ? "不指定" : tagNames.get(target)!;
  };
  const entered = contributionsIn(await listContributions(tx, currency), rangeOf(selection)).map(
    ({ id, date, value, amount, accountId, tagId: target, note, covers, ...row }) => ({
      key: `manual/${id}`,
      target: { contribution: id } as FlowTarget,
      place: placeOf(accountId, target),
      date,
      amount: value,
      outgoing: amount.startsWith("-"),
      source: "manual" as const,
      category: "transfer" as FlowCategory,
      note,
      /** 录入时填的内容，修改时用。 */
      entry: {
        id,
        amount,
        currency: row.currency,
        accountId,
        tagId: target,
        coversPast: row.coversPast,
      },
      /** 标签下还没有账户时，没有资产可以对比，先不计入。 */
      isCounted: covers.length > 0,
    }),
  );

  const flows = [...entered, ...recorded].toSorted((a, b) => b.date.localeCompare(a.date));
  let deposits = new Decimal(0);
  let withdrawals = new Decimal(0);
  for (const { amount, isCounted } of flows) {
    if (!amount || !isCounted) continue;
    if (amount.isPositive()) deposits = deposits.plus(amount);
    else withdrawals = withdrawals.plus(amount);
  }
  const pageCount = Math.max(1, Math.ceil(flows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  return {
    filter,
    deposits,
    /** 负数。 */
    withdrawals,
    net: deposits.plus(withdrawals),
    count: flows.length,
    page: currentPage,
    pageCount,
    flows: flows.slice((currentPage - 1) * pageSize, currentPage * pageSize),
  };
}

/** 平台记录用 id，自动识别的用账户加日期，手动录入的用投入的 id。 */
export type FlowTarget =
  | { id: number }
  | { accountId: number; date: string }
  | { contribution: number };

const id = z.number().int().positive();

export const correctionRequest = z.object({
  target: z.union([
    z.object({ id }).strict(),
    z.object({ accountId: id, date: z.iso.date() }).strict(),
  ]),
  category: z
    .enum(cashFlowCategory.enumValues)
    .describe("transfer 是投入或取出的钱，income 是收益或亏损，existing 是本来就有的资产。"),
});

/**
 * 更正自动识别的出入金属于哪一类。
 * 归类只决定当天的差额算投入、收益还是已有资产，不改变任何一天的资产。
 */
export async function correctCashFlow(
  { db, findProvider }: Pick<RecomputeDeps, "findProvider"> & { db: Database },
  target: Exclude<FlowTarget, { contribution: number }>,
  category: FlowCategory,
) {
  await db.transaction(async (tx) => {
    const found = "id" in target ? eq(cashFlows.id, target.id) : ofDay(target);
    const [flow] = await tx.select().from(cashFlows).where(found);
    if (!flow) throw new RefusedError("没有找到这条记录。");
    const { accountId, date, source } = flow;
    if (source === "initial" && category === "income") {
      throw new RefusedError("接入时的持仓不能算作收益。");
    }
    // 先拿重算用的锁。否则后台正在重算时，两边会互相等对方手里的记录。
    await lockAccount(tx, accountId);
    // 等锁期间推算的记录可能已经重新生成，id 变了，所以仍按原来的条件更新。
    const changed = await tx
      .update(cashFlows)
      .set({ category, corrected: true })
      .where(found)
      .returning({ id: cashFlows.id });
    if (changed.length === 0) throw new RefusedError("没有找到这条记录。");
    // 平台记录算在第一份包含它的快照那天，可能比记录的日期晚。
    const to = source === "platform" ? undefined : date;
    await recomputeAccount({ db: tx, findProvider }, accountId, { from: date, to });
  });
}

const ofDay = ({ accountId, date }: { accountId: number; date: string }) =>
  and(
    eq(cashFlows.accountId, accountId),
    eq(cashFlows.date, date),
    ne(cashFlows.source, "platform"),
  );
