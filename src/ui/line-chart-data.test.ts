import { expect, test } from "vite-plus/test";
import { layoutLineChart } from "./line-chart-data";

const points = [
  { date: "2026-12-18", value: "100" },
  { date: "2026-12-21", value: "110" },
  { date: "2026-12-22", value: "90" },
];

test("周末的变化标在前一个有价格的日子，第一个点之前的不画", () => {
  const { rows, marks } = layoutLineChart(points, [
    { date: "2026-12-10", isIncrease: true },
    { date: "2026-12-20", isIncrease: true },
    { date: "2026-12-22", isIncrease: false },
  ]);
  expect(rows.map(({ day }) => day)).toEqual([0, 3, 4]);
  expect(marks.map(({ day, value, isIncrease }) => [day, value, isIncrease])).toEqual([
    [0, 100, true],
    [4, 90, false],
  ]);
});

test("一直不变时线落在中间，很小的价格也有范围", () => {
  for (const value of ["1", "0.00002", "0"]) {
    const { bottom, span } = layoutLineChart([{ date: "2026-12-18", value }], []);
    expect(span.toNumber()).toBeGreaterThan(0);
    expect(bottom + span.toNumber() / 2).toBeCloseTo(Number(value), 10);
  }
});
