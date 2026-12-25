import { eq } from "drizzle-orm";
import { expect, test } from "vite-plus/test";
import { ensureInstruments } from "../accounts/snapshots";
import { addDays, startOfDay } from "../calendar";
import { instruments, prices } from "../db/schema";
import { benchmarkRefs } from "../prices/benchmarks";
import { getBenchmarks } from "./benchmarks";
import { at, createPortfolio, holding, usd } from "./testing";
import { getOverview } from "./overview";

const refOf = (name: string) => benchmarkRefs.find(({ symbol }) => symbol === name)!;
const [hsi, spx] = [refOf("HSI"), refOf("SPX")];

async function setup() {
  const portfolio = await createPortfolio("2026-12-10");
  await portfolio.db.transaction((tx) => ensureInstruments(tx, benchmarkRefs));
  return portfolio;
}

test("指数从期初那天的收盘价算起，休市的日子沿用之前的，今天用最新价", async () => {
  const { db, setPrices } = await setup();
  await setPrices(hsi, { "2026-12-04": "20000", "2026-12-08": "21000", "2026-12-09": "19000" });
  const days = ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
  const read = () => db.transaction((tx) => getBenchmarks(tx, days));
  // 没有行情的指数不显示。
  expect(await read()).toEqual([
    { symbol: "HSI", name: "恒生指数", rates: ["0", "0", "0.05", "-0.05", "-0.05"] },
  ]);

  const [close] = await db.select().from(prices);
  await db.insert(prices).values({
    instrumentId: close!.instrumentId,
    date: "2026-12-10",
    price: "22000",
    currency: "HKD",
    source: "test",
    isLatest: true,
    asOf: at("2026-12-10", "15:00"),
  });
  expect((await read())[0]!.rates).toEqual(["0", "0", "0.05", "-0.05", "0.1"]);
});

test("行情没有早到期初时先不显示", async () => {
  const { db, setPrices } = await setup();
  await setPrices(spx, { "2026-12-08": "7000", "2026-12-09": "7100" });
  const read = (days: string[]) => db.transaction((tx) => getBenchmarks(tx, days));
  expect(await read(["2026-12-07", "2026-12-08"])).toEqual([]);
  expect(await read(["2026-12-08", "2026-12-09"])).toMatchObject([
    { symbol: "SPX", rates: ["0", "0.01428571"] },
  ]);
  expect(await read([])).toEqual([]);
});

test("比特币每天零点收盘，当天的收盘价可以作为期初", async () => {
  const { db } = await setup();
  const [btc] = await db.select().from(instruments).where(eq(instruments.symbol, "BTC"));
  await db.insert(prices).values(
    [
      ["2026-12-07", "90000"],
      ["2026-12-08", "99000"],
    ].map(([date, price]) => ({
      instrumentId: btc!.id,
      date: date!,
      price: price!,
      currency: "USDT",
      source: "test",
      asOf: startOfDay(addDays(date!, 1)),
    })),
  );
  const read = (days: string[]) => db.transaction((tx) => getBenchmarks(tx, days));
  expect(await read(["2026-12-07", "2026-12-08"])).toMatchObject([
    { symbol: "BTC", rates: ["0", "0.1"] },
  ]);
  expect(await read(["2026-12-06", "2026-12-08"])).toEqual([]);
});

test("总览里指数和走势逐日对应，不算进资产", async () => {
  const { db, deps, connect, setPrices } = await setup();
  const account = await connect("主账户");
  await account.hold(at("2026-12-08"), [holding(usd, "1000")]);
  await setPrices(hsi, { "2026-12-07": "20000", "2026-12-09": "22000" });
  await account.recompute();
  const overview = await getOverview(db, deps.findProvider, { currency: "USD", range: "all" });
  if (overview.state === "empty") throw new Error("应该有数据");
  const { points, benchmarks } = overview.performance;
  expect(points.map(({ date, rate }) => [date, rate])).toEqual([
    ["2026-12-08", "0"],
    ["2026-12-09", "0"],
    ["2026-12-10", "0"],
  ]);
  expect(benchmarks).toEqual([{ symbol: "HSI", name: "恒生指数", rates: ["0", "0.1", "0.1"] }]);
  expect(overview.total.value.toString()).toBe("1000");
});
