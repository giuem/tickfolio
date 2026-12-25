import { describe, expect, test } from "vite-plus/test";
import { addDays, toDay } from "../calendar";
import { BENCHMARKS } from "./benchmarks";
import { fxSourceGroups } from "./fx";
import { sourcesFor } from "./sources";
import type { Instrument } from "./types";

/**
 * 联网检查每个行情源，确认主源和备用源的价格一致。多数是非官方接口，可能随时变化。
 * 默认跳过，用 LIVE_PRICES=1 vp test run src/server/prices/live.test.ts 运行。
 */
const live = describe.skipIf(!process.env.LIVE_PRICES);

const base = { contractAddress: null };
const samples: Instrument[] = [
  { ...base, kind: "stock", market: "US", symbol: "AAPL" },
  { ...base, kind: "stock", market: "US", symbol: "BRK.B" },
  { ...base, kind: "stock", market: "HK", symbol: "00700" },
  { ...base, kind: "stock", market: "CN", symbol: "600519" },
  { ...base, kind: "stock", market: "CN", symbol: "159915" },
  { ...base, kind: "fund", market: "CN", symbol: "110020" },
  { ...base, kind: "fund", market: "CN", symbol: "161125" },
  { ...base, kind: "crypto", market: "", symbol: "BTC" },
  { ...base, kind: "crypto", market: "", symbol: "USDC" },
  ...BENCHMARKS.map(({ market, symbol }) => ({ ...base, kind: "index" as const, market, symbol })),
];
const now = new Date();
const from = addDays(toDay(now), -60);

live.concurrent("行情源", () => {
  test.each(samples)("$symbol", { timeout: 40_000 }, async (instrument) => {
    const histories = await Promise.all(
      sourcesFor(instrument).map(async (source) => {
        const history = await source.load({ fetch, now }, instrument, from);
        expect(history.closes.length, source.id).toBeGreaterThan(30);
        expect(history.latest!.asOf.getTime()).toBeGreaterThan(now.getTime() - 10 * 86_400_000);
        return {
          id: source.id,
          closes: new Map(history.closes.map(({ day, price }) => [day, price.toNumber()])),
        };
      }),
    );
    const [primary, ...backups] = histories;
    for (const { id, closes } of backups) {
      const shared = [...closes].filter(([day]) => primary!.closes.has(day));
      expect(shared.length, id).toBeGreaterThan(30);
      const gaps = shared.map(([day, price]) => Math.abs(price / primary!.closes.get(day)! - 1));
      console.info(`${instrument.symbol} ${id} 和主源最多相差 ${Math.max(...gaps).toFixed(6)}`);
      expect(Math.max(...gaps), id).toBeLessThan(0.005);
    }
  });
});

live.concurrent("汇率", () => {
  for (const { sources } of fxSourceGroups) {
    for (const source of sources) {
      test(source.id, { timeout: 40_000 }, async () => {
        const rates = await source.load({ fetch, now }, from);
        const latest = new Map(rates.map((rate) => [rate.currency, rate.perUsd.toString()]));
        console.info(source.id, latest.get("CNY"), latest.get("HKD"), latest.get("USDT"));
        expect(rates.length).toBeGreaterThan(5);
      });
    }
  }
});
