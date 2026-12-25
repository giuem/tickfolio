import { expect, test } from "vite-plus/test";
import { sampleDays } from "./allocation";
import { getOverview } from "./overview";
import { at, coin, createPortfolio, holding, stock, usd } from "./testing";

const apple = stock("AAPL", "苹果");
const tesla = stock("TSLA", "特斯拉");

async function setup() {
  const portfolio = await createPortfolio("2026-12-10");
  const { db, deps, connect, setPrices } = portfolio;
  const [first, second] = [await connect("甲"), await connect("乙")];
  await first.hold(at("2026-12-01"), [
    holding(apple, "10"),
    holding(tesla, "10"),
    holding(usd, "1000"),
  ]);
  await second.hold(at("2026-12-01"), [holding(apple, "10"), holding(coin("BTC"), "1")]);
  // 特斯拉清仓，换成现金。
  await first.hold(at("2026-12-08"), [holding(apple, "10"), holding(usd, "1800")]);
  await setPrices(apple, { "2026-12-01": "100", "2026-12-05": "130", "2026-12-10": "120" });
  await setPrices(tesla, { "2026-12-01": "100", "2026-12-07": "80" });
  await setPrices(coin("BTC"), { "2026-12-01": "2000" });
  await first.recompute();
  await second.recompute();
  const read = async (range: "all" | "1w") => {
    const overview = await getOverview(db, deps.findProvider, { currency: "USD", range });
    if (overview.state === "empty") throw new Error("应该有数据");
    return overview;
  };
  return { read };
}

const toText = (items: { name: string; gain: { toString(): string } }[]) =>
  items.map(({ name, gain }) => [name, gain.toString()]);

test("收益贡献合并几个账户的同一资产，包括已经清仓的，跟着时间范围变", async () => {
  const { read } = await setup();
  const all = (await read("all")).attribution;
  expect(toText(all.gainers)).toEqual([["苹果", "400"]]);
  expect(toText(all.losers)).toEqual([["特斯拉", "-200"]]);
  // 没有涨跌的不算。
  expect(all.others.count).toBe(0);
  // 从 12 月 3 日算起。
  const week = await read("1w");
  expect(toText(week.attribution.gainers)).toEqual([["苹果", "400"]]);
  expect(week.performance.gain.toString()).toBe("200");
});

test("占比按每天的总资产算，已经没有的类别仍然保留", async () => {
  const { read } = await setup();
  const { days, category, account } = (await read("all")).allocation;
  expect([days[0], days.at(-1), days.length]).toEqual(["2026-12-01", "2026-12-10", 10]);
  const at = (series: typeof category, index: number) =>
    Object.fromEntries(series.map(({ label, shares }) => [label, shares.at(index)]));
  // 6000：美股 3000、加密货币 2000、现金 1000。
  expect(at(category, 0)).toEqual({ 美股: "0.5", 加密货币: "0.3333", 现金: "0.1667" });
  // 6200：美股 2400、加密货币 2000、现金 1800。
  expect(at(category, -1)).toEqual({ 美股: "0.3871", 加密货币: "0.3226", 现金: "0.2903" });
  expect(at(account, 0)).toEqual({ 甲: "0.5", 乙: "0.5" });
});

test("天数很多时隔着取，第一天和最后一天都保留", () => {
  const days = Array.from({ length: 10 }, (_, index) => `第 ${index} 天`);
  expect(sampleDays(days, 10)).toEqual(days);
  expect(sampleDays(days, 4)).toEqual(["第 0 天", "第 3 天", "第 6 天", "第 9 天"]);
  expect(sampleDays(days, 5)).toEqual([
    "第 0 天",
    "第 1 天",
    "第 3 天",
    "第 5 天",
    "第 7 天",
    "第 9 天",
  ]);
});
