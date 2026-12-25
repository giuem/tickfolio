import { and, eq, inArray, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { accounts, dailyValues, instruments } from "../db/schema";
import { Decimal, Ratio } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import { categoryOf } from "./category";
import { inScope, type Scope } from "./scope";

/** 图只有半页宽，天数很多时隔几天取一天。 */
const MAX_POINTS = 150;

/** 从最后一天往前隔着取，第一天总是保留。 */
export function sampleDays(days: readonly string[], limit = MAX_POINTS) {
  const step = Math.ceil(days.length / limit);
  return days.filter((_, index) => index === 0 || (days.length - 1 - index) % step === 0);
}

type Dimension = "category" | "account";

/**
 * days 里每一天，各类别和各平台占总资产的比例。负债和卖出的期权是负数，这时其余的合计超过 1。
 * order 是现在的分组，按它排列，颜色才和现在的分布一致，已经没有的排在后面。
 */
export async function getAllocation(
  tx: Transaction,
  currency: DisplayCurrency,
  allDays: readonly string[],
  order: Record<Dimension, readonly { key: string }[]>,
  scope?: Scope,
) {
  const days = sampleDays(allDays);
  const { accountId, instrumentId, groupKey, date, value } = dailyValues;
  // 每个资产的类别由 categoryOf 决定，传给数据库在那里汇总，不用取回每个资产每天的金额。
  const known = await tx.select().from(instruments);
  const kinds = sql`unnest(
    ${sql.param(known.map(({ id }) => id))}::bigint[],
    ${sql.param(known.map((instrument) => categoryOf(instrument, false)))}::text[]
  ) as kinds(id, category)`;
  const category = sql<string>`case when ${groupKey} is null then kinds.category else 'DeFi' end`;
  const rows = await tx
    .select({
      date,
      accountId,
      category,
      value: sql`sum(${value})`.mapWith((text: string) => new Decimal(text)),
    })
    .from(dailyValues)
    .innerJoin(kinds, eq(instrumentId, sql`kinds.id`))
    .where(and(eq(dailyValues.currency, currency), inArray(date, days), inScope(accountId, scope)))
    .groupBy(date, accountId, category);
  const names = await tx.select({ id: accounts.id, name: accounts.name }).from(accounts);
  const accountName = new Map(names.map(({ id, name }) => [String(id), name]));

  const totals = new Map<string, Decimal>();
  for (const row of rows) {
    totals.set(row.date, (totals.get(row.date) ?? new Decimal(0)).plus(row.value));
  }
  const seriesBy = (dimension: Dimension) => {
    const groups = new Map<string, Map<string, Decimal>>();
    for (const row of rows) {
      const key = dimension === "account" ? String(row.accountId) : row.category;
      const group = groups.get(key) ?? new Map<string, Decimal>();
      group.set(row.date, (group.get(row.date) ?? new Decimal(0)).plus(row.value));
      groups.set(key, group);
    }
    const current = order[dimension].map(({ key }) => key);
    const past = [...groups.keys()].filter((key) => !current.includes(key)).toSorted();
    return [...current, ...past].map((key) => ({
      label: dimension === "account" ? accountName.get(key)! : key,
      shares: days.map((day) => {
        const total = totals.get(day);
        const part = groups.get(key)?.get(day);
        return part && total?.gt(0)
          ? new Ratio(part).div(total).toDecimalPlaces(4).toString()
          : "0";
      }),
    }));
  };
  return { days, category: seriesBy("category"), account: seriesBy("account") };
}
