import { expect, test } from "vite-plus/test";
import { type SortKey, matchesSearch, sortRows } from "./rows";

const rows = [
  { name: "甲", value: "900", dayRate: "-0.02", unrealized: { gain: "7" }, gain: "5" },
  { name: "乙", value: "10000", dayRate: null, unrealized: { gain: "12" }, gain: "-30" },
  { name: "丙", value: "80", dayRate: "0.1", unrealized: null, gain: "0" },
];
const order = (by: SortKey, ascending = false) =>
  sortRows(rows, { by, ascending })
    .map(({ name }) => name)
    .join("");

test("按数值大小排，没有涨跌幅的总在最后", () => {
  expect(order("value")).toBe("乙甲丙");
  expect(order("value", true)).toBe("丙甲乙");
  expect(order("day")).toBe("丙甲乙");
  expect(order("day", true)).toBe("甲丙乙");
  expect(order("gain")).toBe("甲丙乙");
  expect(order("unrealized")).toBe("乙甲丙");
  expect(order("unrealized", true)).toBe("甲乙丙");
});

test("搜索名称、代码、账户和仓位里的代币", () => {
  const apple = { name: "苹果", symbol: "AAPL", accountName: "长桥、IBKR", legs: [] };
  const pool = {
    name: "Aave V3",
    symbol: null,
    accountName: "主钱包",
    legs: [{ symbol: "WETH" }, { symbol: "USDC" }],
  };
  const found = (query: string) =>
    [apple, pool].filter((asset) => matchesSearch(asset, query)).map(({ name }) => name);
  expect(found("aapl")).toEqual(["苹果"]);
  expect(found("usdc")).toEqual(["Aave V3"]);
  expect(found("ibkr 苹果")).toEqual(["苹果"]);
  expect(found("ibkr usdc")).toEqual([]);
  expect(found("")).toEqual(["苹果", "Aave V3"]);
});
