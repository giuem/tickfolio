import { expect, test } from "vite-plus/test";
import { filterChips, filterSearch, resolveSelection, toggleFilter } from "./account-filter";
import { arrangeTags } from "./tag-tree";

const options = {
  tags: arrangeTags([
    { id: 1, name: "加密货币", scope: [10, 11] },
    { id: 2, name: "加密货币/DeFi", scope: [11] },
    { id: 3, name: "加密货币/现货", scope: [10] },
    { id: 4, name: "长期", scope: [10, 12] },
    { id: 5, name: "空的", scope: [] },
  ]),
  accounts: [10, 11, 12, 13].map((id) => ({ id })),
};
const scopeOf = (search: Parameters<typeof resolveSelection>[0]) =>
  resolveSelection(search, options).scope;

test("标签和账户取并集，重复的账户只算一次", () => {
  expect(scopeOf({})).toBeUndefined();
  expect(scopeOf({ tag: 1 })).toEqual([10, 11]);
  expect(scopeOf({ tag: "1,4", account: 13 })).toEqual([10, 11, 12, 13]);
  expect(scopeOf({ account: "12,13" })).toEqual([12, 13]);
});

test("已经删除的不起作用，标签下没有账户时范围是空的", () => {
  expect(scopeOf({ tag: 99, account: 98 })).toBeUndefined();
  expect(scopeOf({ tag: "99,2" })).toEqual([11]);
  expect(scopeOf({ tag: 5 })).toEqual([]);
});

test("网址格式不对时不筛选", () => {
  for (const value of ["1,", "a", -1, 1.5, [1]]) {
    expect(filterSearch.tag.parse(value)).toBeUndefined();
  }
  expect(filterSearch.tag.parse("1,2")).toBe("1,2");
  expect(filterSearch.tag.parse(3)).toBe(3);
});

test("可以逐个加上和取消，选了标签就不再单独记录它包含的", () => {
  const toggle = (search: object, kind: "tag" | "account", id: number) =>
    toggleFilter(search, options, kind, id);
  expect(toggle({}, "account", 13)).toEqual({ tag: undefined, account: 13 });
  expect(toggle({ account: 13 }, "account", 11)).toEqual({ tag: undefined, account: "11,13" });
  expect(toggle({ tag: 2, account: "10,13" }, "tag", 1)).toEqual({ tag: 1, account: 13 });
  expect(toggle({ tag: "1,4", account: 13 }, "tag", 1)).toEqual({ tag: 4, account: 13 });
  expect(toggle({ tag: 4 }, "tag", 4)).toEqual({ tag: undefined, account: undefined });
});

test("选中下级时，上级那一格写出完整名称", () => {
  const chips = (tag: string) =>
    filterChips(options.tags, resolveSelection({ tag }, options).tags).map(({ text, selected }) => [
      text,
      selected,
    ]);
  expect(chips("1")).toEqual([
    ["加密货币", true],
    ["长期", false],
    ["空的", false],
  ]);
  expect(chips("2,4").slice(0, 2)).toEqual([
    ["加密货币 / DeFi", true],
    ["长期", true],
  ]);
  expect(chips("2,3")[0]).toEqual(["加密货币 / DeFi 等 2 个", true]);
});
