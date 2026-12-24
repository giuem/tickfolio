import { describe, expect, test } from "vite-plus/test";
import { evm } from "~/server/providers/evm";
import { addItems, applyResults, parseItems } from "./account-items";

const FIRST = "0x42b9df65b219b3dd36ff330a4dd8f327a6ada990";
const SECOND = "0x9026a229b535ecf0162dfe48fdeb3c75f7b2a7ae";
const { auth } = evm;
const pattern = (auth.type === "fields" && auth.fields[0]?.itemPattern) || "";
const parse = (text: string) => parseItems(text, pattern);

describe("识别地址", () => {
  test.each([
    `${FIRST}\n${SECOND}\n`,
    `  ${FIRST}，${SECOND};${FIRST}`,
    // 从别处复制时，几个地址可能连在一起。
    `${FIRST}${SECOND}`,
    `0X${FIRST.slice(2).toUpperCase()}、${SECOND}`,
  ])("不管怎么分隔，统一大小写并去重：%j", (text) => {
    expect(parse(text)).toEqual({ values: [FIRST, SECOND], rest: "" });
  });

  test("多一位或少一位都不算，认不出的部分留下来", () => {
    expect(parse(`${FIRST}0`)).toEqual({ values: [], rest: `${FIRST}0` });
    expect(parse(FIRST.slice(0, -1)).values).toEqual([]);
    expect(parse(`${FIRST}, vitalik.eth`)).toEqual({ values: [FIRST], rest: "vitalik.eth" });
    expect(parse(" , ")).toEqual({ values: [], rest: "" });
  });
});

test("名称接着编号，已经在列表里的地址保持原样", () => {
  const options = { baseName: "EVM 钱包", names: ["EVM 钱包", "EVM 钱包 3"] };
  const [first] = addItems([], [FIRST], options);
  expect(first).toEqual({ value: FIRST, name: "EVM 钱包 2" });
  const renamed = { ...first!, name: "长期" };
  expect(addItems([renamed], [FIRST, SECOND], options)).toEqual([
    renamed,
    { value: SECOND, name: "EVM 钱包 2" },
  ]);
});

test("添加后只留下失败的并记录原因，等待期间新加的行保留", () => {
  const row = (value: string, name = value) => ({ value, name });
  const adding = [row("a"), { ...row("b"), error: "上次的原因" }, row("c")];
  const results = [{}, { error: "查询失败" }, {}];
  expect(applyResults([row("a"), row("b", "改名"), row("c"), row("d")], adding, results)).toEqual([
    { value: "b", name: "改名", error: "查询失败" },
    row("d"),
  ]);
});
