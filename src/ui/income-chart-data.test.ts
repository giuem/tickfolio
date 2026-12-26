import { expect, test } from "vite-plus/test";
import { layoutIncomeChart } from "./income-chart-data";

test("没有利息时柱子居中，从 0 画起", () => {
  const { dividends, interests, bottom, ticks } = layoutIncomeChart(
    [
      { month: "2026-11", dividend: "0", interest: "0" },
      { month: "2026-12", dividend: "50", interest: "0" },
    ],
    100,
  );
  expect(dividends).toHaveLength(1);
  expect((dividends[0]!.from + dividends[0]!.to) / 2).toBeCloseTo(1);
  expect(interests).toEqual([]);
  expect(bottom).toBe(0);
  expect(ticks.map(String)).toEqual(["50"]);
});

test("付出的利息画在 0 以下，和分红并排", () => {
  const { dividends, interests, bottom, top, ticks } = layoutIncomeChart(
    [{ month: "2026-12", dividend: "100", interest: "-20" }],
    100,
  );
  expect(dividends[0]!.to).toBeCloseTo(interests[0]!.from);
  expect(interests[0]!.amount).toBe(-20);
  expect(bottom).toBeLessThan(-20);
  expect(top).toBeGreaterThan(100);
  expect(ticks.map(String)).toEqual(["-20", "100"]);
});
