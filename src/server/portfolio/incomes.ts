import { and, eq, gt, lte } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { incomes, instruments } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import { MarketData } from "./market-data";
import { inScope, type Scope } from "./scope";

/** 平台记录的一笔分红、利息、税或手续费，按当天汇率换算。 */
export interface Income {
  date: string;
  kind: (typeof incomes.$inferSelect)["kind"];
  /** 收入为正，支出为负。 */
  amount: Decimal;
  /** 分红来自哪个资产，平台没有说明时为空。 */
  instrument: { id: number; name: string; symbol: string } | null;
}

/** after 之后到 through 为止的记录，从旧到新。 */
export async function loadIncomes(
  tx: Transaction,
  currency: DisplayCurrency,
  { after, through }: { after: string; through: string },
  scope: Scope,
): Promise<Income[]> {
  const rows = await tx
    .select({
      date: incomes.date,
      kind: incomes.kind,
      amount: incomes.amount,
      currency: incomes.currency,
      instrument: { id: instruments.id, name: instruments.name, symbol: instruments.symbol },
    })
    .from(incomes)
    .leftJoin(instruments, eq(instruments.id, incomes.instrumentId))
    .where(
      and(gt(incomes.date, after), lte(incomes.date, through), inScope(incomes.accountId, scope)),
    )
    .orderBy(incomes.date, incomes.id);
  if (rows.length === 0) return [];
  const market = await MarketData.load(
    tx,
    [],
    rows[0]!.date,
    through,
    rows.map((row) => row.currency),
  );
  return rows.flatMap((row) => {
    const money = { amount: new Decimal(row.amount), currency: row.currency };
    const amount = market.convert(money, row.date, currency);
    return amount ? [{ ...row, amount }] : [];
  });
}

const groups = [
  { label: "分红（税后）", kinds: ["dividend", "tax"] },
  { label: "利息", kinds: ["interest"] },
  { label: "手续费", kinds: ["fee"] },
] as const satisfies { label: string; kinds: Income["kind"][] }[];

export type UnassignedPart = (typeof groups)[number]["label"] | "买卖价差和其他";

/**
 * 不属于某个资产的收益由哪些部分组成，相加等于 total。
 * 平台没有记录的都在最后一项：成交价和收盘价的差、换汇，以及交易所和钱包的利息和手续费。
 */
export function splitUnassigned(total: Decimal, items: readonly Income[]) {
  const recorded = groups.map(({ label, kinds }) => ({
    label: label as UnassignedPart,
    gain: Decimal.sum(
      0,
      ...items
        .filter(({ kind }) => (kinds as readonly string[]).includes(kind))
        .map((item) => item.amount),
    ),
  }));
  const rest = total.minus(Decimal.sum(0, ...recorded.map(({ gain }) => gain)));
  return [...recorded, { label: "买卖价差和其他" as UnassignedPart, gain: rest }];
}
