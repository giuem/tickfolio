import { and, asc, eq, gt, isNull, lte, min, or } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays } from "../calendar";
import { accounts, incomes, instruments, snapshots } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import type { PositionProvider } from "../providers/types";
import { MarketData } from "./market-data";
import { getPeriod } from "./performance";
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

const sumWhere = (items: readonly Income[], kinds: readonly Income["kind"][]) =>
  Decimal.sum(0, ...items.filter(({ kind }) => kinds.includes(kind)).map(({ amount }) => amount));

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
    gain: sumWhere(items, kinds),
  }));
  const rest = total.minus(Decimal.sum(0, ...recorded.map(({ gain }) => gain)));
  return [...recorded, { label: "买卖价差和其他" as UnassignedPart, gain: rest }];
}

/** 最多显示几个月。 */
const MONTHS = 24;

const totalsOf = (items: readonly Income[]) => ({
  dividend: sumWhere(items, ["dividend"]),
  /** 负数。 */
  tax: sumWhere(items, ["tax"]),
  interest: sumWhere(items, ["interest"]),
  /** 负数。 */
  fee: sumWhere(items, ["fee"]),
});

/** 到 last 为止的月份，从旧到新，例如 "2026-12"。 */
function monthsUntil(first: string, last: string) {
  const [year, month] = last.split("-").map(Number) as [number, number];
  return Array.from({ length: MONTHS }, (_, index) =>
    new Date(Date.UTC(year, month - MONTHS + index, 1)).toISOString().slice(0, 7),
  ).filter((value) => value >= first);
}

/** 会给出记录、但还没有取全的账户。 */
async function listPending(
  tx: Transaction,
  findProvider: (id: string) => PositionProvider,
  scope: Scope,
) {
  const rows = await tx
    .select({ name: accounts.name, providerId: accounts.providerId })
    .from(accounts)
    .innerJoin(snapshots, eq(snapshots.accountId, accounts.id))
    .where(inScope(accounts.id, scope))
    .groupBy(accounts.id)
    .having(or(isNull(accounts.incomesSince), gt(accounts.incomesSince, min(snapshots.takenAt))))
    .orderBy(asc(accounts.id));
  return rows
    .filter(({ providerId }) => findProvider(providerId).fetchIncomes !== undefined)
    .map(({ name }) => name);
}

/** 分红、利息和手续费的合计，每月的收入，以及每个资产的分红。 */
export async function getIncomeReport(
  tx: Transaction,
  currency: DisplayCurrency,
  findProvider: (id: string) => PositionProvider,
  scope?: Scope,
) {
  const pending = await listPending(tx, findProvider, scope);
  const period = await getPeriod(tx, scope);
  const items = period
    ? await loadIncomes(tx, currency, { after: period.first, through: period.through }, scope)
    : [];
  if (!period || items.length === 0) return { state: "empty" as const, pending };

  const yearAgo = addDays(period.through, -365);
  const isRecent = ({ date }: Income) => date > yearAgo;
  const earned = items.filter(({ kind }) => kind !== "fee");
  const byMonth = Map.groupBy(earned, ({ date }) => date.slice(0, 7));
  const dividends = items.filter(({ kind }) => kind === "dividend");
  return {
    state: "ready" as const,
    pending,
    since: period.first,
    year: totalsOf(items.filter(isRecent)),
    all: totalsOf(items),
    /** 从有收入的第一个月起。 */
    months: monthsUntil(earned[0]?.date.slice(0, 7) ?? "9999-12", period.through).map((month) => {
      const found = byMonth.get(month) ?? [];
      return {
        month,
        dividend: sumWhere(found, ["dividend", "tax"]),
        interest: sumWhere(found, ["interest"]),
      };
    }),
    assets: [...Map.groupBy(dividends, ({ instrument }) => instrument?.id ?? null)]
      .map(([id, found]) => ({
        id,
        name: found[0]!.instrument?.name ?? "没有说明来源",
        symbol: found[0]!.instrument?.symbol ?? null,
        year: sumWhere(found.filter(isRecent), ["dividend"]),
        all: sumWhere(found, ["dividend"]),
        count: found.length,
        last: found.at(-1)!.date,
      }))
      .toSorted((a, b) => b.all.cmp(a.all)),
  };
}
