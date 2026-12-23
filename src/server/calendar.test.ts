import { expect, test } from "vite-plus/test";
import { addDays, eachDay, startOfDay, toDay } from "./calendar";

test("按北京时间零点分界", () => {
  expect(toDay(new Date("2026-12-23T15:59:59Z"))).toBe("2026-12-23");
  expect(toDay(new Date("2026-12-23T16:00:00Z"))).toBe("2026-12-24");
  expect(startOfDay("2026-12-24").toISOString()).toBe("2026-12-23T16:00:00.000Z");
});

test("日期加减跨月和跨年", () => {
  expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  expect(eachDay("2026-12-30", "2027-01-01")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);
  expect(eachDay("2026-12-02", "2026-12-01")).toEqual([]);
});
