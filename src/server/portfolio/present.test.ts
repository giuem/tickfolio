import { expect, test } from "vite-plus/test";
import { Decimal } from "../decimal";
import { present } from "./present";

const page = {
  total: new Decimal("123456.789"),
  rate: "0.05",
  date: "2026-12-24",
  empty: null,
  items: [{ name: "苹果", value: new Decimal("61728.3945") }, { value: new Decimal("-0.1") }],
};

test("金额变成十进制字符串，其他内容不变", () => {
  expect(present(page, { hidden: false })).toEqual({
    ...page,
    total: "123456.789",
    items: [{ name: "苹果", value: "61728.3945" }, { value: "-0.1" }],
  });
});

test("隐藏时只保留金额之间的比例", () => {
  expect(present(page, { hidden: true })).toEqual({
    ...page,
    total: "1000000",
    items: [{ name: "苹果", value: "500000" }, { value: "-0.81" }],
  });
  expect(present({ total: new Decimal(0) }, { hidden: true })).toEqual({ total: "0" });
});
