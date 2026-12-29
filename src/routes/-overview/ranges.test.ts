import { expect, test } from "vite-plus/test";
import { checkSpan, formatSpan } from "./ranges";

test("短日期去掉前面的零", () => {
  expect(formatSpan({ from: "2024-03-01", to: "2025-12-31" })).toBe("24/3/1–25/12/31");
  expect(formatSpan({ from: "2009-01-05", to: "2010-10-10" })).toBe("9/1/5–10/10/10");
});

test("自选的日期要填完整、顺序正确，并且在有数据的范围里", () => {
  const available = { first: "2023-06-01", last: "2026-12-29" };
  const check = (from: string, to: string) => checkSpan({ from, to }, available);
  expect(check("2023-06-01", "2026-12-29")).toBeUndefined();
  expect(check("2024-03-01", "2024-03-01")).toBeUndefined();
  expect(check("", "2024-03-01")).toHaveProperty("from");
  expect(check("2024-03-01", "")).toHaveProperty("to");
  expect(check("2024-03-02", "2024-03-01")).toHaveProperty("to");
  expect(check("2023-05-31", "2024-03-01")).toHaveProperty("from");
  expect(check("2024-03-01", "2026-12-30")).toHaveProperty("to");
});
