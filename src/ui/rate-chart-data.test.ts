import { expect, test } from "vite-plus/test";
import { layoutRateChart, rateTicks } from "./rate-chart-data";

const labels = (low: number, high: number) => rateTicks(low, high).map((tick) => tick.label);

test("刻度间隔整齐，跨度小时保留小数", () => {
  expect(labels(-0.225, 0.18)).toEqual(["−20%", "−10%", "0%", "+10%"]);
  expect(labels(-0.4, 0.7)).toEqual(["−40%", "−20%", "0%", "+20%", "+40%", "+60%"]);
  expect(labels(-0.03, 0.12)).toEqual(["0%", "+5%", "+10%"]);
  expect(labels(-0.02, 0.02)).toEqual(["−2%", "−1%", "0%", "+1%", "+2%"]);
  expect(labels(0, 0.004)).toEqual(["0.0%", "+0.1%", "+0.2%", "+0.3%", "+0.4%"]);
});

test("纵轴包含所有的线和 0，按日历日期定位", () => {
  const points = [
    { date: "2026-12-01", rate: "0", drawdown: "0" },
    { date: "2026-12-04", rate: "0.1", drawdown: "0" },
  ];
  const { rows, lines, bottom, top, lastDay } = layoutRateChart(points, [{ rates: ["0", "-0.1"] }]);
  expect(rows).toEqual([
    { day: 0, rate: 0 },
    { day: 3, rate: 0.1 },
  ]);
  expect(lines).toEqual([
    [
      { day: 0, rate: 0 },
      { day: 3, rate: -0.1 },
    ],
  ]);
  expect(lastDay).toBe(3);
  expect(bottom).toBeCloseTo(-0.112);
  expect(top).toBeCloseTo(0.112);
});

test("一直没有涨跌时，纵轴仍有范围", () => {
  const { bottom, top, ticks } = layoutRateChart(
    [{ date: "2026-12-01", rate: "0", drawdown: "0" }],
    [],
  );
  expect(bottom).toBeLessThan(0);
  expect(top).toBeGreaterThan(0);
  expect(ticks.some((tick) => tick.value === 0)).toBe(true);
});
