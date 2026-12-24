import { expect, test } from "vite-plus/test";
import { arrangeTags, cleanTagName, isWithin, lineageOf, withoutAncestors } from "./tag-tree";

test("去掉多余的空格和空的级别", () => {
  expect(cleanTagName(" 加密货币 / DeFi/ ")).toBe("加密货币/DeFi");
  expect(cleanTagName("//")).toBe("");
});

test("只有同一个名称或用 / 接着的才算下级", () => {
  expect(lineageOf("a/b/c")).toEqual(["a", "a/b", "a/b/c"]);
  expect(isWithin("美股/长期", "美股")).toBe(true);
  expect(isWithin("美股", "美股")).toBe(true);
  expect(isWithin("美股基金", "美股")).toBe(false);
});

test("下级紧跟在上级后面，没有上级时归到更上一级", () => {
  const names = ["a/b/c", "x/y", "b", "a", "a/d/e", "a/b"];
  const arranged = arrangeTags(names.map((name) => ({ name })));
  expect(arranged.map(({ name, label, depth }) => [name, label, depth])).toEqual([
    ["x/y", "x/y", 0],
    ["b", "b", 0],
    ["a", "a", 0],
    ["a/d/e", "d/e", 1],
    ["a/b", "b", 1],
    ["a/b/c", "c", 2],
  ]);
});

test("有下级时去掉上级，没有下级的保留", () => {
  expect(withoutAncestors(["a", "a/b", "a/b/c", "a/d", "ab"])).toEqual(["a/b/c", "a/d", "ab"]);
  expect(withoutAncestors(["a", "ab"])).toEqual(["a", "ab"]);
});
