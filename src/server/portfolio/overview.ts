import { and, eq, gt, max, ne, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, backfills, dailyValues } from "../db/schema";
import { Decimal } from "../decimal";
import type { PositionProvider } from "../providers/types";
import { getAllocation } from "./allocation";
import { getAttribution } from "./attribution";
import { getBenchmarks } from "./benchmarks";
import type { DisplayCurrency } from "./calculate";
import { getFreshness } from "./freshness";
import { getHoldings, loadFigures } from "./holdings";
import { loadIncomes } from "./incomes";
import { getInvested } from "./invested";
import { moneyWeighted } from "./money-weighted";
import { baselineOfMonths, getMonthly } from "./monthly";
import {
  accountSpan,
  getPeriod,
  loadDays,
  performanceSince,
  type Period,
  startOf,
} from "./performance";
import { baselineOf, endOf, type OverviewRange, pastYears } from "./ranges";
import { readConsistently } from "./read";
import { inScope, resolveFilter, type Scope } from "./scope";
import type { FilterSearch } from "../../ui/account-filter";

export interface OverviewQuery extends FilterSearch {
  currency: DisplayCurrency;
  range: OverviewRange;
  /** 只看有这个标签或它的下级的账户。 */
}

/**
 * 只有一部分账户补了历史时，从哪天起所有账户都有数据。没有补过历史时为空。
 * 第一天没有本来就有的资产的账户，是从零开始的，再早也没有数据可缺。
 */
async function completeSince(tx: Transaction, scope: Scope) {
  if ((await tx.$count(backfills)) === 0) return null;
  const span = accountSpan(tx);
  const [latest] = await tx
    .select({ first: max(span.first) })
    .from(accounts)
    .innerJoinLateral(span, sql`true`)
    .innerJoin(
      dailyValues,
      and(eq(dailyValues.accountId, accounts.id), eq(dailyValues.date, span.first)),
    )
    .where(
      and(
        eq(dailyValues.currency, "USD"),
        ne(dailyValues.existing, "0"),
        inScope(accounts.id, scope),
      ),
    );
  return latest?.first ?? null;
}

/** 今年以前有每日数据的年份，新的在前。中间清空过的年份没有数据，不算在内。 */
async function yearsWithData(tx: Transaction, { first, through }: Period, scope: Scope) {
  const years = pastYears(first, through);
  if (years.length === 0) return [];
  const { rows } = await tx.execute<{ year: number }>(sql`
    select year from unnest(${sql.param(years)}::int[]) as years(year)
    where exists (
      select from ${dailyValues}
      where ${and(
        eq(dailyValues.currency, "USD"),
        // 第一天只是期初，没有收益。
        gt(dailyValues.date, first),
        sql`${dailyValues.date} between make_date(year, 1, 1) and make_date(year, 12, 31)`,
        inScope(dailyValues.accountId, scope),
      )}
    )
    order by year desc
  `);
  return rows.map(({ year }) => year);
}

export function getOverview(
  db: Database,
  findProvider: (id: string) => PositionProvider,
  { currency, range, ...requested }: OverviewQuery,
) {
  return readConsistently(db, async (tx) => {
    const now = new Date();
    const freshness = await getFreshness(tx, findProvider, now);
    const { selection, scope, filter } = await resolveFilter(tx, requested);
    const period = await getPeriod(tx, scope);
    if (!period) {
      const connected = (await tx.$count(accounts, inScope(accounts.id, scope))) > 0;
      return { state: "empty" as const, filter, connected };
    }
    const { through } = period;
    const end = endOf(range, through);
    const start = startOf(period, baselineOf(range, through));
    // 选的时间还没有数据时，只有一天，收益是零。
    const from = start < end ? start : end;
    // 走势图和月度收益的时间几乎总是重叠，每日合计只读一次。
    const monthsFrom = startOf(period, baselineOfMonths(through));
    const earliest = from < monthsFrom ? from : monthsFrom;
    const days = await loadDays(tx, currency, { from: earliest, through }, scope);
    const performance = performanceSince(
      days.filter(({ date }) => date <= end),
      from,
    );
    const { netFlow, existing, gain, date } = dailyValues;
    const amount = (value: string) => new Decimal(value);
    const figures = await loadFigures(tx, currency, period, scope, {
      netFlow: sql`sum(${netFlow})`.mapWith(amount),
      existing: sql`sum(${existing})`.mapWith(amount),
      /** 走势图那段时间的收益。 */
      rangeGain:
        sql`coalesce(sum(${gain}) filter (where ${date} > ${from} and ${date} <= ${end}), 0)`.mapWith(
          amount,
        ),
    });
    const { total, groups, movers } = await getHoldings(tx, currency, scope, { period, figures });
    const complete = await completeSince(tx, scope);
    const toShare = ({ label, value }: (typeof groups.category)[number]) => ({ label, value });
    return {
      state: "ready" as const,
      filter,
      invested: await getInvested(tx, currency, figures, selection),
      /** 每日数据还没有算到今天时，算到了哪天。 */
      behind: through < toDay(now) ? through : null,
      /** 可以选来看的时间。years 是今年以前的年份。 */
      available: {
        first: period.first,
        last: through,
        years: await yearsWithData(tx, period, scope),
      },
      total,
      performance: {
        opening: amount(performance.opening),
        netFlow: amount(performance.netFlow),
        existing: amount(performance.existing),
        gain: amount(performance.gain),
        closing: amount(performance.closing),
        /** 时间加权收益率，不受出入金影响，用来和指数比较。 */
        rate: performance.rate,
        /** 按实际投入的钱算的收益率和年化。 */
        moneyWeighted: moneyWeighted(performance.points),
        maxDrawdown: performance.maxDrawdown,
        /** 这一天之前缺少一部分账户。 */
        incompleteBefore: complete && complete > from ? complete : null,
        points: performance.points.map((point) => ({
          date: point.date,
          value: amount(point.value),
          principal: amount(point.principal),
          gain: amount(point.gain),
          rate: point.rate,
          drawdown: point.drawdown,
        })),
        /** 同一段时间里各个指数和比特币的涨跌幅，和 points 逐日对应。 */
        benchmarks: await getBenchmarks(
          tx,
          performance.points.map(({ date }) => date),
        ),
      },
      monthly: await getMonthly(tx, performanceSince(days, monthsFrom).points),
      groups: {
        category: groups.category.map(toShare),
        account: groups.account.map(toShare),
        currency: groups.currency.map(toShare),
        asset: groups.asset.map(toShare),
      },
      /** 走势图那段时间里，各组的占比怎么变化。 */
      allocation: await getAllocation(
        tx,
        currency,
        performance.points.map(({ date }) => date),
        groups,
        scope,
      ),
      movers,
      /** 走势图那段时间的收益来自哪些资产。 */
      attribution: await getAttribution(
        tx,
        figures.map(({ rangeGain, ...row }) => ({ ...row, gain: rangeGain })),
        await loadIncomes(tx, currency, { after: from, through: end }, scope),
      ),
      freshness,
    };
  });
}
