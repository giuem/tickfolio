import { expect, test } from "vite-plus/test";
import { ensureInstruments } from "../accounts/snapshots";
import { benchmarkRefs } from "../prices/benchmarks";
import { baselineOfMonths, getMonthly } from "./monthly";
import { getPerformance } from "./performance";
import { at, createPortfolio, holding, stock } from "./testing";

const apple = stock("AAPL", "苹果");
const spx = benchmarkRefs.find(({ symbol }) => symbol === "SPX")!;

async function setup(first: string) {
  const portfolio = await createPortfolio("2026-12-10");
  const { db, connect } = portfolio;
  await db.transaction((tx) => ensureInstruments(tx, benchmarkRefs));
  const account = await connect("主账户");
  await account.hold(at(first), [holding(apple, "10")]);
  const read = async () => {
    await account.recompute();
    const { months, compared } = await db.transaction(async (tx) => {
      const performance = await getPerformance(tx, "USD", baselineOfMonths("2026-12-10"));
      return getMonthly(tx, performance!.points);
    });
    return { compared, months: months.map((row) => ({ ...row, gain: row.gain.toString() })) };
  };
  return { ...portfolio, account, read };
}

test("每个月从上个月最后一天算起，第一个月从接入那天算起，这个月算到现在", async () => {
  const { setPrices, account, read } = await setup("2026-10-15");
  await setPrices(apple, {
    "2026-10-15": "100",
    "2026-10-31": "110",
    "2026-11-20": "150",
    "2026-11-30": "99",
    "2026-12-10": "198",
  });
  // 加仓不影响收益率，只影响收益。
  await account.hold(at("2026-11-30"), [holding(apple, "20")]);
  await setPrices(spx, { "2026-10-15": "7000", "2026-10-31": "7700", "2026-12-09": "3850" });
  expect(await read()).toEqual({
    compared: "标普 500",
    months: [
      { month: "2026-10", rate: "0.1", gain: "100", compared: "0.1" },
      { month: "2026-11", rate: "-0.1", gain: "-110", compared: "0" },
      { month: "2026-12", rate: "1", gain: "1980", compared: "-0.5" },
    ],
  });
});

test("在月底接入时，那个月没有收益，不显示；没有指数行情时只显示自己的", async () => {
  const { setPrices, read } = await setup("2026-11-30");
  await setPrices(apple, { "2026-11-30": "100", "2026-12-10": "120" });
  expect(await read()).toEqual({
    compared: null,
    months: [{ month: "2026-12", rate: "0.2", gain: "200", compared: null }],
  });
});

test("最多显示最近 24 个月", async () => {
  const { setPrices, read } = await setup("2024-03-10");
  await setPrices(apple, { "2024-03-10": "100", "2025-01-15": "120" });
  const { months } = await read();
  expect(months).toHaveLength(24);
  expect(months[0]).toMatchObject({ month: "2025-01", rate: "0.2", gain: "200" });
  expect(months.at(-1)!.month).toBe("2026-12");
});
