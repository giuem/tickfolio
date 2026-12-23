import { expect, test } from "vite-plus/test";
import { type ValuePoint, dateTicks, incompleteDay, layoutValueChart } from "./value-chart-data";

const toDate = (index: number) =>
  new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);

function series(length: number, overrides: Partial<ValuePoint> = {}): ValuePoint[] {
  return Array.from({ length }, (_, index) => ({
    date: toDate(index),
    value: "100",
    principal: "100",
    gain: "0.1",
    ...overrides,
  }));
}

test("130 天以内每天一条，不含期初那天", () => {
  const { bars, weekly } = layoutValueChart(series(131));
  expect(weekly).toBe(false);
  expect(bars).toHaveLength(130);
  expect(bars[0]).toEqual({ day: 1, gain: 0.1, direction: "gain" });
});

test("超过 130 天从最后一天往前按周合并", () => {
  const { bars, weekly } = layoutValueChart(series(132));
  expect(weekly).toBe(true);
  expect(bars).toHaveLength(19);
  // 131 天 = 18 整周 + 最早的 5 天。用十进制相加，没有浮点误差。
  expect(bars[0]).toEqual({ day: 3, gain: 0.5, direction: "gain" });
  expect(bars.at(-1)).toEqual({ day: 128, gain: 0.7, direction: "gain" });
});

test("中间缺少日期时按日历日期定位", () => {
  const points = series(3);
  points[2]!.date = toDate(10);
  const { rows, bars } = layoutValueChart(points);
  expect(rows.map((row) => row.day)).toEqual([0, 1, 10]);
  expect(bars.map((bar) => bar.day)).toEqual([1, 10]);
});

test("本金在变化当天画成台阶", () => {
  const points = series(3);
  points[2]!.principal = "150";
  const { steps } = layoutValueChart(points);
  expect(steps.map((step) => [step.day, step.principal])).toEqual([
    [0, 100],
    [1, 100],
    [2, 100],
    [2, 150],
  ]);
});

test("只有一个点或金额不变时，纵轴仍有范围", () => {
  const { bars, bottom, span, lastDay } = layoutValueChart(series(1));
  expect({ bars, bottom, lastDay }).toEqual({ bars: [], bottom: 99, lastDay: 0 });
  expect(span.toString()).toBe("2");
});

test("日期轴不重复同一天", () => {
  const firstDay = Date.UTC(2026, 11, 30) / 86_400_000;
  expect(dateTicks(firstDay, 0, 5)).toEqual([{ day: 0, label: "12/30", anchor: "end" }]);
  expect(dateTicks(firstDay, 2, 5).map((tick) => tick.label)).toEqual(["12/30", "12/31", "1/1"]);
  expect(dateTicks(firstDay, 200, 3).map((tick) => tick.label)).toEqual([
    "2026/12",
    "2027/4",
    "2027/7",
  ]);
});

test("不完整数据的分界线限制在图内", () => {
  const firstDay = Date.UTC(2026, 0, 1) / 86_400_000;
  expect(incompleteDay(firstDay, 10, "2026-01-01")).toBeNull();
  expect(incompleteDay(firstDay, 10, "2026-01-05")).toBe(4);
  expect(incompleteDay(firstDay, 10, "2027-01-01")).toBe(10);
});
