import { and, eq, gte, min, sum } from "drizzle-orm";
import type { Database } from "../db/client";
import { dailyValues } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "./calculate";

export interface PerformancePoint {
  date: string;
  value: string;
  /** 期初资产加上期初以来的净入金。 */
  principal: string;
  gain: string;
}

/**
 * 从 baseline 当天结束到现在的表现。baseline 早于第一笔数据时，从有数据的第一天开始。
 * 期初 + 净入金 + 收益 = 当前。
 */
export async function getPerformance(db: Database, currency: DisplayCurrency, baseline?: string) {
  const scope = eq(dailyValues.currency, currency);
  const [first] = await db
    .select({ date: min(dailyValues.date) })
    .from(dailyValues)
    .where(scope);
  if (!first?.date) return undefined;
  const from = baseline && baseline > first.date ? baseline : first.date;
  const days = await db
    .select({
      date: dailyValues.date,
      value: sum(dailyValues.value),
      netFlow: sum(dailyValues.netFlow),
      gain: sum(dailyValues.gain),
    })
    .from(dailyValues)
    .where(and(scope, gte(dailyValues.date, from)))
    .groupBy(dailyValues.date)
    .orderBy(dailyValues.date);

  const opening = new Decimal(days[0]?.value ?? 0);
  let value = opening;
  let netFlow = new Decimal(0);
  let gain = new Decimal(0);
  let growth = new Decimal(1);
  const points: PerformancePoint[] = [];
  for (const [index, day] of days.entries()) {
    const dayGain = index === 0 ? new Decimal(0) : new Decimal(day.gain!);
    if (index > 0) {
      netFlow = netFlow.plus(day.netFlow!);
      gain = gain.plus(dayGain);
      // 收益率按日连乘。净入金按当天结束时发生处理，所以除以前一天的资产。
      if (value.gt(0)) growth = growth.times(dayGain.div(value).plus(1));
    }
    value = new Decimal(day.value!);
    points.push({
      date: day.date,
      value: value.toString(),
      principal: opening.plus(netFlow).toString(),
      gain: dayGain.toString(),
    });
  }
  return {
    from,
    opening: opening.toString(),
    netFlow: netFlow.toString(),
    gain: gain.toString(),
    closing: value.toString(),
    rate: growth.minus(1).toDecimalPlaces(8).toString(),
    points,
  };
}
