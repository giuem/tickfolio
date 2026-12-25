import { expect, test } from "vite-plus/test";
import { layoutShareHistory } from "./share-history-data";

test("每天从 0 叠到 1，按日历日期定位", () => {
  const { bands, lastDay } = layoutShareHistory(
    ["2026-12-01", "2026-12-04"],
    [
      { label: "美股", shares: ["0.75", "0.5"] },
      { label: "现金", shares: ["0.25", "0.5"] },
    ],
  );
  expect(lastDay).toBe(3);
  expect(bands).toEqual([
    [
      { day: 0, from: 0, to: 0.75 },
      { day: 3, from: 0, to: 0.5 },
    ],
    [
      { day: 0, from: 0.75, to: 1 },
      { day: 3, from: 0.5, to: 1 },
    ],
  ]);
});

test("负数不占高度，没有资产的日子是空的", () => {
  const { bands } = layoutShareHistory(
    ["2026-12-01", "2026-12-02"],
    [
      { label: "美股", shares: ["1.25", "0"] },
      { label: "期权", shares: ["-0.25", "0"] },
    ],
  );
  expect(bands.map((rows) => rows.map(({ from, to }) => [from, to]))).toEqual([
    [
      [0, 1],
      [0, 0],
    ],
    [
      [1, 1],
      [0, 0],
    ],
  ]);
});
