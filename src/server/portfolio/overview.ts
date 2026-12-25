import { and, eq, max, min, ne } from "drizzle-orm";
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
import { getHoldings } from "./holdings";
import { getInvested } from "./invested";
import { moneyWeighted } from "./money-weighted";
import { getMonthly } from "./monthly";
import { getPerformance } from "./performance";
import { baselineOf, type Range } from "./ranges";
import { readConsistently } from "./read";
import { inScope, resolveTag, type Scope } from "./scope";

export interface OverviewQuery {
  currency: DisplayCurrency;
  range: Range;
  /** 只看有这个标签或它的下级的账户。 */
  tag?: number;
}

/**
 * 只有一部分账户补了历史时，从哪天起所有账户都有数据。没有补过历史时为空。
 * 第一天没有本来就有的资产的账户，是从零开始的，再早也没有数据可缺。
 */
async function completeSince(tx: Transaction, scope: Scope) {
  if ((await tx.$count(backfills)) === 0) return null;
  const starts = tx
    .select({ accountId: dailyValues.accountId, first: min(dailyValues.date).as("first") })
    .from(dailyValues)
    .where(and(eq(dailyValues.currency, "USD"), inScope(dailyValues.accountId, scope)))
    .groupBy(dailyValues.accountId)
    .as("starts");
  const [latest] = await tx
    .select({ first: max(starts.first) })
    .from(starts)
    .innerJoin(
      dailyValues,
      and(eq(dailyValues.accountId, starts.accountId), eq(dailyValues.date, starts.first)),
    )
    .where(and(eq(dailyValues.currency, "USD"), ne(dailyValues.existing, "0")));
  return latest?.first ?? null;
}

export function getOverview(
  db: Database,
  findProvider: (id: string) => PositionProvider,
  { currency, range, tag }: OverviewQuery,
) {
  return readConsistently(db, async (tx) => {
    const now = new Date();
    const freshness = await getFreshness(tx, findProvider, now);
    const { tag: selected, scope, tags } = await resolveTag(tx, tag);
    const filter = { tag: selected?.id, tags };
    const { through, total, groups, movers } = await getHoldings(tx, currency, scope);
    const performance = await getPerformance(tx, currency, baselineOf(range, through), scope);
    if (!performance) {
      const connected = (await tx.$count(accounts, inScope(accounts.id, scope))) > 0;
      return { state: "empty" as const, filter, connected };
    }
    const complete = await completeSince(tx, scope);
    const amount = (value: string) => new Decimal(value);
    const toShare = ({ label, value }: (typeof groups.category)[number]) => ({ label, value });
    return {
      state: "ready" as const,
      filter,
      invested: await getInvested(tx, currency, { through, tag: selected }),
      /** 每日数据还没有算到今天时，算到了哪天。 */
      behind: through < toDay(now) ? through : null,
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
        incompleteBefore: complete && complete > performance.from ? complete : null,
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
      monthly: await getMonthly(tx, currency, through, scope),
      groups: { category: groups.category.map(toShare), account: groups.account.map(toShare) },
      /** 走势图那段时间里，各类别和各平台的占比怎么变化。 */
      allocation: await getAllocation(
        tx,
        currency,
        performance.points.map(({ date }) => date),
        groups,
        scope,
      ),
      movers,
      /** 走势图那段时间的收益来自哪些资产。 */
      attribution: await getAttribution(tx, currency, { from: performance.from, through }, scope),
      freshness,
    };
  });
}
