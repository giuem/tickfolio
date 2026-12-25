import { and, between, eq, isNotNull, max, min, sql, sum } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { addDays } from "../calendar";
import type { Database } from "../db/client";
import { accounts, dailyValues } from "../db/schema";
import { Decimal, Ratio } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import { inScope, type Scope } from "./scope";

export interface PerformancePoint {
  date: string;
  value: string;
  /** 期初资产加上期初以来的净投入和新接入的资产。 */
  principal: string;
  gain: string;
  /** 从期初到这天的时间加权收益率。 */
  rate: string;
  /** 比期初以来的最高点低多少，没有低时是 0。 */
  drawdown: string;
}

/**
 * 每个账户的每日数据从哪天到哪天，和 accounts 做 lateral join。没有数据的账户为空。
 * 逐个账户从索引的两端取，不用扫描全部每日数据。
 */
export const accountSpan = (db: Database | Transaction) =>
  db
    .select({
      first: min(dailyValues.date).as("first"),
      last: max(dailyValues.date).as("last"),
    })
    .from(dailyValues)
    .where(and(eq(dailyValues.accountId, accounts.id), eq(dailyValues.currency, "USD")))
    .as("span");

/**
 * 每日数据的第一天和最后一天。
 * 第一天没有本来就有的资产时，账户是从零开始的，所以从前一天算起，第一笔入金才会算作投入。
 * 各账户是先后重算的，有的账户还没算到最新一天时，取大家都算到的那天，否则合计会少几个账户。
 * 最后一天金额为零的账户已经清空，之后不再有数据，不算在内。
 */
export async function getPeriod(db: Database | Transaction, scope?: Scope) {
  const span = accountSpan(db);
  const spans = db
    .select({ accountId: accounts.id, first: span.first, last: span.last })
    .from(accounts)
    .innerJoinLateral(span, isNotNull(span.first))
    .where(inScope(accounts.id, scope));
  const { rows } = await db.execute<{
    first: string | null;
    through: string;
    from_zero: boolean;
  }>(sql`
    with last_days (account_id, first, last) as (${spans})
    select min(first)::text as first, coalesce(
      min(last) filter (where exists (
        select from daily_values
        where currency = 'USD' and date = last and value <> 0
          and daily_values.account_id = last_days.account_id
      )),
      greatest(max(last), (select max(computed_through) from accounts where ${inScope(accounts.id, scope) ?? sql`true`}))
    )::text as through,
    not exists (
      select from daily_values
      where currency = 'USD' and existing <> 0 and ${inScope(dailyValues.accountId, scope) ?? sql`true`}
        and date = (select min(first) from last_days)
    ) as from_zero
    from last_days
  `);
  const { first, through, from_zero: fromZero } = rows[0]!;
  return first ? { first: fromZero ? addDays(first, -1) : first, through } : undefined;
}

export type Period = NonNullable<Awaited<ReturnType<typeof getPeriod>>>;

/** 从哪天的期末开始算。baseline 早于第一笔数据时，从有数据的第一天开始。 */
export const startOf = ({ first }: Period, baseline: string | undefined) =>
  baseline && baseline > first ? baseline : first;

/** 每天的合计，按日期排列。 */
export function loadDays(
  db: Database | Transaction,
  currency: DisplayCurrency,
  { from, through }: { from: string; through: string },
  scope: Scope,
) {
  return db
    .select({
      date: dailyValues.date,
      value: sum(dailyValues.value),
      netFlow: sum(dailyValues.netFlow),
      gain: sum(dailyValues.gain),
      existing: sum(dailyValues.existing),
    })
    .from(dailyValues)
    .where(
      and(
        eq(dailyValues.currency, currency),
        between(dailyValues.date, from, through),
        inScope(dailyValues.accountId, scope),
      ),
    )
    .groupBy(dailyValues.date)
    .orderBy(dailyValues.date);
}

type Day = Awaited<ReturnType<typeof loadDays>>[number];

/**
 * 从 baseline 当天结束到现在的表现。baseline 早于第一笔数据时，从有数据的第一天开始。
 * 期初 + 净投入 + 新接入的资产 + 收益 = 当前。
 */
export async function getPerformance(
  db: Database | Transaction,
  currency: DisplayCurrency,
  baseline?: string,
  scope?: Scope,
) {
  const period = await getPeriod(db, scope);
  if (!period) return undefined;
  const from = startOf(period, baseline);
  const days = await loadDays(db, currency, { from, through: period.through }, scope);
  return performanceSince(days, from);
}

/** 从 from 的期末开始算的表现。days 可以从更早的日期开始，早于 from 的不算。 */
export function performanceSince(all: readonly Day[], from: string) {
  const days = all.filter(({ date }) => date >= from);
  // 期初那天什么都没有持有时没有数据，不能把后来的入金当成期初。
  if (days[0]?.date !== from) {
    days.unshift({ date: from, value: "0", netFlow: "0", gain: "0", existing: "0" });
  }

  const opening = new Decimal(days[0]?.value ?? 0);
  let value = opening;
  let netFlow = new Decimal(0);
  let existing = new Decimal(0);
  let gain = new Decimal(0);
  let growth = new Ratio(1);
  let peak = growth;
  let maxDrawdown = new Decimal(0);
  const rateSoFar = () => growth.minus(1).toDecimalPlaces(8).toString();
  const points: PerformancePoint[] = [];
  for (const [index, day] of days.entries()) {
    const dayGain = index === 0 ? new Decimal(0) : new Decimal(day.gain!);
    if (index > 0) {
      existing = existing.plus(day.existing!);
      netFlow = netFlow.plus(day.netFlow!).minus(day.existing!);
      gain = gain.plus(dayGain);
      // 收益率按日连乘。净入金按当天结束时发生处理，所以除以前一天的资产。
      if (value.gt(0)) growth = growth.times(new Ratio(dayGain).div(value).plus(1));
    }
    peak = Ratio.max(peak, growth);
    const drawdown = growth.div(peak).minus(1).toDecimalPlaces(8);
    maxDrawdown = Decimal.min(maxDrawdown, drawdown);
    value = new Decimal(day.value!);
    points.push({
      date: day.date,
      value: value.toString(),
      principal: opening.plus(netFlow).plus(existing).toString(),
      gain: dayGain.toString(),
      rate: rateSoFar(),
      drawdown: drawdown.toString(),
    });
  }
  return {
    from,
    opening: opening.toString(),
    netFlow: netFlow.toString(),
    /** 这段时间里新接入的已有资产。 */
    existing: existing.toString(),
    gain: gain.toString(),
    closing: value.toString(),
    rate: rateSoFar(),
    maxDrawdown: maxDrawdown.toString(),
    points,
  };
}
