import { expect, test } from "vite-plus/test";
import { layoutMonthChart, monthTicks, type MonthPoint } from "./month-chart-data";

const toMonths = (count: number, compared: string | null = "0.02"): MonthPoint[] =>
  Array.from({ length: count }, (_, index) => ({
    month: new Date(Date.UTC(2026, 12 - count + index, 1)).toISOString().slice(0, 7),
    rate: "-0.05",
    gain: "-100",
    compared,
  }));

test("自己的和指数的柱子挨着，中间是这个月的位置", () => {
  const { mine, others, bottom, top } = layoutMonthChart(toMonths(2), 20);
  expect(mine.map(({ from, to }) => [from, to])).toEqual([
    [-0.35, 0],
    [0.65, 1],
  ]);
  expect(others.map(({ from, to }) => [from, to])).toEqual([
    [0, 0.35],
    [1, 1.35],
  ]);
  expect(mine[0]!.direction).toBe("loss");
  expect(bottom).toBeLessThan(-0.05);
  expect(top).toBeGreaterThan(0.02);
});

test("没有指数时柱子居中，月份很少时柱子不会太宽", () => {
  const { mine, others } = layoutMonthChart(toMonths(1, null), 900);
  expect(others).toEqual([]);
  expect(mine[0]!.from).toBeCloseTo(-0.01);
  expect(mine[0]!.to).toBeCloseTo(0.01);
});

test("月份标签从最后一个月往前隔着写", () => {
  expect(monthTicks(toMonths(3), 8).map(({ label }) => label)).toEqual([
    "2026/10",
    "2026/11",
    "2026/12",
  ]);
  expect(monthTicks(toMonths(24), 4).map(({ label }) => label)).toEqual([
    "2025/6",
    "2025/12",
    "2026/6",
    "2026/12",
  ]);
});
