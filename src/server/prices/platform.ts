import { sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { toDay } from "../calendar";
import { prices } from "../db/schema";
import type { Decimal } from "../decimal";

export const PLATFORM = "platform";

/**
 * 保存平台报出的单价。期权和冷门代币没有行情源，靠它估值。
 * 有行情源的资产以行情源为准，除非那边已经 3 天没有更新。
 */
export async function savePlatformPrices(
  tx: Transaction,
  takenAt: Date,
  quotes: { instrumentId: number; price: Decimal; currency: string }[],
) {
  if (quotes.length === 0) return;
  const date = toDay(takenAt);
  // 同一资产可能既在钱包里，又在几个 DeFi 仓位里，而一条语句不能写同一行两次。
  const unique = new Map(quotes.map((quote) => [quote.instrumentId, quote]));
  const rows = [...unique.values()].map(({ instrumentId, price, currency }) => ({
    instrumentId,
    price: price.toString(),
    currency,
    date,
    source: PLATFORM,
    asOf: takenAt,
  }));
  const set = {
    price: sql`excluded.price`,
    currency: sql`excluded.currency`,
    date: sql`excluded.date`,
    source: sql`excluded.source`,
    asOf: sql`excluded.as_of`,
  };
  await tx
    .insert(prices)
    .values(rows)
    .onConflictDoUpdate({
      target: [prices.instrumentId, prices.date],
      targetWhere: sql`not ${prices.isLatest}`,
      set,
      setWhere: sql`${prices.source} = ${PLATFORM}`,
    });
  await tx
    .insert(prices)
    .values(rows.map((row) => ({ ...row, isLatest: true })))
    .onConflictDoUpdate({
      target: [prices.instrumentId],
      targetWhere: sql`${prices.isLatest}`,
      set,
      setWhere: sql`(${prices.source} = ${PLATFORM} and excluded.as_of >= ${prices.asOf})
        or excluded.as_of > ${prices.asOf} + interval '3 days'`,
    });
}
