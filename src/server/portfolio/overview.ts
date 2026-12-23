import { toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts } from "../db/schema";
import { Decimal } from "../decimal";
import type { PositionProvider } from "../providers/types";
import type { DisplayCurrency } from "./calculate";
import { getFreshness } from "./freshness";
import { getHoldings } from "./holdings";
import { getPerformance } from "./performance";
import { baselineOf, type Range } from "./ranges";
import { readConsistently } from "./read";

export interface OverviewQuery {
  currency: DisplayCurrency;
  range: Range;
}

export function getOverview(
  db: Database,
  findProvider: (id: string) => PositionProvider,
  { currency, range }: OverviewQuery,
) {
  return readConsistently(db, async (tx) => {
    const now = new Date();
    const freshness = await getFreshness(tx, findProvider, now);
    const { through, total, groups, movers } = await getHoldings(tx, currency);
    const performance = await getPerformance(tx, currency, baselineOf(range, through));
    if (!performance) {
      return { state: "empty" as const, connected: (await tx.$count(accounts)) > 0 };
    }
    const amount = (value: string) => new Decimal(value);
    const toShare = ({ label, value }: (typeof groups.category)[number]) => ({ label, value });
    return {
      state: "ready" as const,
      /** 每日数据还没有算到今天时，算到了哪天。 */
      behind: through < toDay(now) ? through : null,
      total,
      performance: {
        opening: amount(performance.opening),
        netFlow: amount(performance.netFlow),
        gain: amount(performance.gain),
        closing: amount(performance.closing),
        rate: performance.rate,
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
