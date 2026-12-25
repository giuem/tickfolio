import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { dailyValues, instruments } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import { loadGroupNames } from "./holdings";
import { inScope, type Scope } from "./scope";

/** 赚得最多和亏得最多的各列几项。 */
const TOP = 5;

const sumOf = (gains: readonly Decimal[]) => Decimal.sum(0, ...gains);

/**
 * from 之后到 through 为止，每个资产赚了或亏了多少，包括已经清仓的。
 * 所有部分相加等于 getPerformance 的收益。几个账户都有的同一资产合并成一项。
 */
export async function getAttribution(
  tx: Transaction,
  currency: DisplayCurrency,
  { from, through }: { from: string; through: string },
  scope?: Scope,
) {
  const { accountId, instrumentId, groupKey, date, gain } = dailyValues;
  const rows = await tx
    .select({
      accountId,
      instrumentId,
      groupKey,
      gain: sql`sum(${gain})`.mapWith((value: string) => new Decimal(value)),
    })
    .from(dailyValues)
    .where(
      and(
        eq(dailyValues.currency, currency),
        gt(date, from),
        lte(date, through),
        inScope(accountId, scope),
      ),
    )
    .groupBy(accountId, instrumentId, groupKey);
  const ids = [...new Set(rows.flatMap((row) => row.instrumentId ?? []))];
  const keys = [...new Set(rows.flatMap((row) => row.groupKey ?? []))];
  const named = await tx
    .select({ id: instruments.id, name: instruments.name })
    .from(instruments)
    .where(inArray(instruments.id, ids));
  const nameOf = new Map(named.map(({ id, name }) => [id, name]));
  const groupNames = keys.length > 0 ? await loadGroupNames(tx, ids, keys) : undefined;

  const assets = rows.filter((row) => row.instrumentId !== null);
  const items = [
    ...Map.groupBy(assets, (row) =>
      row.groupKey ? `${row.accountId}/${row.groupKey}` : row.instrumentId!,
    ).values(),
  ]
    .map((members) => {
      const { instrumentId: id, groupKey: key } = members[0]!;
      return {
        name: key ? (groupNames?.get(key) ?? key) : nameOf.get(id!)!,
        gain: sumOf(members.map((row) => row.gain)),
      };
    })
    .filter((item) => !item.gain.isZero())
    .toSorted((a, b) => b.gain.cmp(a.gain));
  // 显示时四舍五入成 0 的不上榜。
  const visible = items.filter((item) => !item.gain.toDecimalPlaces(0).isZero());
  const gainers = visible.filter((item) => item.gain.gt(0)).slice(0, TOP);
  const losers = visible
    .filter((item) => item.gain.lt(0))
    .slice(-TOP)
    .toReversed();
  const listed = new Set([...gainers, ...losers]);
  const others = items.filter((item) => !listed.has(item));
  return {
    gainers,
    /** 亏得最多的在前。 */
    losers,
    others: { count: others.length, gain: sumOf(others.map((item) => item.gain)) },
    /** 分红、利息和手续费等，不属于某个资产。 */
    unassigned: sumOf(rows.filter((row) => row.instrumentId === null).map((row) => row.gain)),
  };
}
