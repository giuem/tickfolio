import { and, eq } from "drizzle-orm";
import { vi } from "vite-plus/test";
import { writePlatformCashFlows, writeSnapshot } from "../accounts/snapshots";
import { accounts, fxRates, instruments, prices } from "../db/schema";
import { createTestDb } from "../db/testing";
import { Decimal } from "../decimal";
import { createMemoryProvider } from "../providers/testing";
import type { InstrumentRef, ProviderPosition } from "../providers/types";
import { recomputeAccount, type DayRange, type RecomputeDeps } from "./recompute";

export const usd: InstrumentRef = {
  kind: "cash",
  symbol: "USD",
  name: "美元现金",
  currency: "USD",
};
export const stock = (symbol: string, name: string, market = "US"): InstrumentRef => ({
  kind: "stock",
  market,
  symbol,
  name,
  currency: market === "HK" ? "HKD" : "USD",
});
export const coin = (symbol: string): InstrumentRef => ({
  kind: "crypto",
  symbol,
  name: symbol,
  currency: "USD",
});

/** 北京时间某天的某个时刻，默认中午。 */
export const at = (day: string, time = "12:00") => new Date(`${day}T${time}:00+08:00`);

export const holding = (instrument: InstrumentRef, quantity: string): ProviderPosition => ({
  instrument,
  quantity: new Decimal(quantity),
});

/** 空的测试库。“recorded”平台提供出入金记录，其余平台靠持仓变化推算。 */
export async function createPortfolio(today: string) {
  vi.useFakeTimers({ now: at(today, "20:00"), toFake: ["Date"] });
  const db = await createTestDb();
  await db.insert(fxRates).values([
    { date: "2026-01-01", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-01-01", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  const { provider } = createMemoryProvider();
  const deps: RecomputeDeps = {
    db,
    findProvider: (id) =>
      id === "recorded"
        ? provider
        : { ...provider, id, fetchCashFlows: undefined, fetchIncomes: undefined },
  };

  return {
    db,
    deps,
    connect: async (name: string, providerId = "inferred", { recordCashFlows = true } = {}) => {
      const [row] = await db
        .insert(accounts)
        .values({ providerId, name, recordCashFlows, lastSuccessAt: new Date() })
        .returning();
      const accountId = row!.id;
      return {
        id: accountId,
        hold: (takenAt: Date, positions: ProviderPosition[]) =>
          db.transaction((tx) =>
            writeSnapshot(tx, { accountId, takenAt, source: "sync", positions }),
          ),
        record: (occurredAt: Date, instrument: InstrumentRef, amount: string) =>
          db.transaction((tx) =>
            writePlatformCashFlows(tx, accountId, [
              {
                externalId: `${occurredAt.getTime()} ${amount}`,
                occurredAt,
                instrument,
                amount: new Decimal(amount),
              },
            ]),
          ),
        recompute: (range: DayRange = { from: "0001-01-01" }) =>
          recomputeAccount(deps, accountId, range),
      };
    },
    /** 写入收盘价，键是北京时间的日期。资产要先出现在快照里。 */
    setPrices: async (
      { kind, symbol, currency }: InstrumentRef,
      closes: Record<string, string>,
    ) => {
      const [row] = await db
        .select()
        .from(instruments)
        .where(and(eq(instruments.symbol, symbol), eq(instruments.kind, kind)));
      await db.insert(prices).values(
        Object.entries(closes).map(([date, price]) => ({
          instrumentId: row!.id,
          date,
          price,
          currency,
          source: "test",
          asOf: at(date, "05:00"),
        })),
      );
    },
  };
}
