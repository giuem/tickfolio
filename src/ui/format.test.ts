import { Decimal } from "decimal.js";
import { describe, expect, test } from "vite-plus/test";
import {
  directionOf,
  formatAxis,
  formatClock,
  formatDate,
  formatDuration,
  formatMoment,
  formatMoney,
  formatPercent,
  formatRounded,
  formatUpcoming,
  sharesOf,
} from "./format";

const usd = { currency: "USD", hidden: false } as const;

describe("formatMoney", () => {
  test.each([
    ["258600", {}, "$258,600"],
    ["1234567.891", {}, "$1,234,568"],
    ["999.5", {}, "$1,000"],
    ["-9876.54", {}, "−$9,877"],
    ["1934.2", { signed: true }, "+$1,934"],
    ["0.3", { signed: true }, "$0"],
    ["-0.3", { signed: true }, "$0"],
    ["258600", { cents: true }, "$258,600.00"],
    ["-0.005", { cents: true }, "−$0.01"],
  ])("%s %o → %s", (value, options, expected) => {
    expect(formatMoney(value, { ...usd, ...options })).toBe(expected);
  });

  test("超出 number 精度的金额不丢位", () => {
    expect(formatMoney("9007199254740993.01", { ...usd, cents: true })).toBe(
      "$9,007,199,254,740,993.01",
    );
  });

  test("按货币显示符号", () => {
    expect(formatMoney("1", { currency: "CNY", hidden: false })).toBe("¥1");
    expect(formatMoney("-1", { currency: "HKD", hidden: false })).toBe("−HK$1");
  });

  test("隐藏时不透露正负和位数", () => {
    const options = { currency: "HKD", hidden: true, signed: true, cents: true } as const;
    expect(formatMoney("-123456.78", options)).toBe("HK$ ••••");
  });
});

test.each([
  ["0.0142", { digits: 2, signed: true }, "+1.42%"],
  ["-0.0035", { digits: 2 }, "−0.35%"],
  ["0.00004", { digits: 2, signed: true }, "0.00%"],
  ["0.3977", { digits: 1 }, "39.8%"],
  ["12.5", { digits: 2 }, "1,250.00%"],
] as const)("formatPercent %s %o → %s", (value, options, expected) => {
  expect(formatPercent(value, options)).toBe(expected);
});

test.each([
  ["1234.56289012", "1,234.56"],
  ["20", "20.00"],
  ["-5000", "−5,000.00"],
  ["0.04567891", "0.04568"],
  ["0.00031297", "0.000313"],
  ["0.5", "0.50"],
  ["0.99999", "1.00"],
  ["0.000000001234", "0.000000001234"],
  ["0", "0"],
])("formatRounded %s → %s", (value, expected) => {
  expect(formatRounded(value)).toBe(expected);
});

test("涨跌按显示精度判断", () => {
  expect(directionOf("0.6", 0)).toBe("gain");
  expect(directionOf("-0.6", 0)).toBe("loss");
  expect(directionOf("-0.3", 0)).toBe("flat");
});

test("占比", () => {
  expect(sharesOf(["75", "25"])).toEqual(["0.75", "0.25"]);
  expect(sharesOf(["0", "0"])).toEqual(["0", "0"]);
  expect(sharesOf([])).toEqual([]);
});

test.each([
  [["192258", "229177", "266096"], "92000", ["19 万", "23 万", "27 万"]],
  [["250100", "254700", "259300"], "11500", ["25.0 万", "25.5 万", "25.9 万"]],
  [["258500", "258600", "258700"], "250", ["25.85 万", "25.86 万", "25.87 万"]],
  [["5158.4", "5200", "5241.6"], "104", ["5,158", "5,200", "5,242"]],
])("坐标轴 %o，跨度 %s", (ticks, span, expected) => {
  const values = ticks.map((tick) => new Decimal(tick));
  expect(formatAxis(values, new Decimal(span), false)).toEqual(expected);
  expect(formatAxis(values, new Decimal(span), true)).toEqual(["••", "••", "••"]);
});

test("日期", () => {
  expect(formatDate("2026-01-05")).toBe("2026 年 1 月 5 日");
});

test.each([
  ["2026-12-24T04:00:30Z", "刚刚"],
  // 服务器时钟稍慢时，不出现负数。
  ["2026-12-24T04:02:00Z", "刚刚"],
  ["2026-12-24T03:48:00Z", "13 分钟前"],
  ["2026-12-23T23:30:00Z", "今天 07:30"],
  ["2026-12-23T12:10:00Z", "昨天 20:10"],
  ["2026-12-22T15:59:00Z", "12 月 22 日"],
  ["2025-12-31T15:59:00Z", "2025 年 12 月 31 日"],
])("%s 显示为%s", (at, expected) => {
  expect(formatMoment(at, "2026-12-24T04:01:00Z")).toBe(expected);
});

test.each([
  ["2026-12-22T15:59:00Z", "12 月 22 日 23:59"],
  ["2026-12-23T12:10:00Z", "昨天 20:10"],
  ["2026-12-24T04:01:00Z", "今天 12:01"],
  ["2026-12-24T16:00:00Z", "明天 00:00"],
  ["2027-01-01T01:30:00Z", "2027 年 1 月 1 日 09:30"],
])("时刻 %s 显示为%s", (at, expected) => {
  expect(formatClock(at, "2026-12-24T04:01:00Z")).toBe(expected);
});

test.each([
  ["2026-12-24T04:00:00Z", "马上"],
  ["2026-12-24T04:01:20Z", "1 分钟后"],
  ["2026-12-24T05:00:00Z", "59 分钟后"],
  ["2026-12-24T05:01:00Z", "今天 13:01"],
])("下次 %s 显示为%s", (at, expected) => {
  expect(formatUpcoming(at, "2026-12-24T04:01:00Z")).toBe(expected);
});

test.each([
  [300, "不到 1 秒"],
  [12_400, "12 秒"],
  [59_700, "1 分 0 秒"],
  [185_000, "3 分 5 秒"],
  [3_900_000, "1 小时 5 分"],
])("%d 毫秒显示为%s", (duration, expected) => {
  expect(formatDuration(duration)).toBe(expected);
});
