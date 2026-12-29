import { expect, test } from "vite-plus/test";
import { Decimal } from "../decimal";
import { getOverview } from "./overview";
import { overviewRange, type OverviewRange } from "./ranges";
import { at, createPortfolio, holding, stock, usd } from "./testing";

const apple = stock("AAPL", "苹果");

async function setup() {
  const portfolio = await createPortfolio("2026-12-10");
  const { db, deps, connect, setPrices } = portfolio;
  const main = await connect("主账户");
  await main.hold(at("2023-06-01"), [holding(apple, "10")]);
  // 2024 年全年没有持仓。
  await main.hold(at("2023-09-01"), []);
  await main.hold(at("2025-03-01"), [holding(apple, "10")]);
  await setPrices(apple, {
    "2023-06-01": "100",
    "2023-08-31": "120",
    "2025-03-01": "200",
    "2025-12-31": "250",
    "2026-12-10": "240",
  });
  await main.recompute();
  const later = await connect("后来的");
  await later.hold(at("2026-05-01"), [holding(usd, "100")]);
  await later.recompute();
  const read = async (range: OverviewRange, account?: number) => {
    const overview = await getOverview(db, deps.findProvider, { currency: "USD", range, account });
    if (overview.state === "empty") throw new Error("应该有数据");
    const { performance, attribution, available } = overview;
    const { gainers, losers, others, unassigned } = attribution;
    const parts = [...gainers, ...losers, others, ...unassigned].map((part) => part.gain);
    return {
      years: available.years,
      first: available.first,
      last: available.last,
      from: performance.points[0]!.date,
      through: performance.points.at(-1)!.date,
      gain: performance.gain.toString(),
      closing: performance.closing.toString(),
      attributed: Decimal.sum(...parts).toString(),
      days: overview.allocation.days.at(-1),
    };
  };
  return { read, main, later };
}

test("看以前的某一年时，从上一年最后一天算到那年最后一天", async () => {
  const { read } = await setup();
  expect(await read(2025)).toMatchObject({
    from: "2024-12-31",
    through: "2025-12-31",
    gain: "500",
    closing: "2500",
    attributed: "500",
    days: "2025-12-31",
  });
  // 今年和“今年”一样，算到今天。
  expect(await read(2026)).toEqual(await read("ytd"));
  expect(await read(2026)).toMatchObject({ gain: "-100", through: "2026-12-10" });
});

test("只列出今年以前有数据的年份，跟着筛选的账户变化", async () => {
  const { read, main, later } = await setup();
  expect((await read("ytd")).years).toEqual([2025, 2023]);
  expect((await read("1w", main.id)).years).toEqual([2025, 2023]);
  expect((await read("ytd", later.id)).years).toEqual([]);
});

test("自选的时间包含开始和结束那两天", async () => {
  const { read } = await setup();
  // 12 月 31 日从 200 涨到 250。
  expect(await read("2025-12-31..2025-12-31")).toMatchObject({
    from: "2025-12-30",
    through: "2025-12-31",
    gain: "500",
    attributed: "500",
  });
  expect(await read("2025-12-01..2025-12-30")).toMatchObject({ gain: "0", closing: "2000" });
  expect(await read("2025-01-01..2025-12-31")).toEqual(await read(2025));
  // 超出有数据的范围时，只算有数据的部分。
  expect(await read("2020-01-01..2030-01-01")).toEqual(await read("all"));
  expect(await read("all")).toMatchObject({ first: "2023-06-01", last: "2026-12-10" });
});

test("自选的时间要是真实的日期，开始不能晚于结束", () => {
  const isValid = (range: unknown) => overviewRange.safeParse(range).success;
  expect(isValid("2024-02-29..2024-03-01")).toBe(true);
  expect(isValid("2024-03-01..2024-03-01")).toBe(true);
  expect(isValid("2023-02-29..2023-03-01")).toBe(false);
  expect(isValid("2024-03-02..2024-03-01")).toBe(false);
  expect(isValid("2024-03-01")).toBe(false);
});

test("那一年还没有数据时，收益是零", async () => {
  const { read, later } = await setup();
  expect(await read(2025, later.id)).toMatchObject({
    from: "2025-12-31",
    through: "2025-12-31",
    gain: "0",
    closing: "0",
    attributed: "0",
  });
});
