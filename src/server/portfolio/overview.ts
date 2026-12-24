import { min } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, backfills, snapshots } from "../db/schema";
import { Decimal } from "../decimal";
import type { PositionProvider } from "../providers/types";
import type { DisplayCurrency } from "./calculate";
import { getFreshness } from "./freshness";
import { getHoldings } from "./holdings";
import { getInvested } from "./invested";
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

/** 只有一部分账户补了历史时，从哪天起所有账户都有数据。没有补过历史时为空。 */
async function completeSince(tx: Transaction, scope: Scope) {
  if ((await tx.$count(backfills)) === 0) return null;
  const starts = await tx
    .select({ first: min(snapshots.takenAt) })
    .from(snapshots)
    .where(inScope(snapshots.accountId, scope))
    .groupBy(snapshots.accountId);
  const days = starts.flatMap(({ first }) => (first ? [toDay(first)] : []));
  return days.toSorted().at(-1) ?? null;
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
        rate: performance.rate,
        /** 这一天之前缺少一部分账户。 */
        incompleteBefore: complete && complete > performance.from ? complete : null,
        points: performance.points.map((point) => ({
          date: point.date,
          value: amount(point.value),
          principal: amount(point.principal),
          gain: amount(point.gain),
        })),
      },
      groups: { category: groups.category.map(toShare), account: groups.account.map(toShare) },
      movers,
      freshness,
    };
  });
}
