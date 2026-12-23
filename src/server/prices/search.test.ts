import { expect, test, vi } from "vite-plus/test";
import { replay, type Replies } from "../providers/testing";
import { searchInstruments } from "./search";

const EASTMONEY = "GET searchapi.eastmoney.com/api/suggest/get";
const YAHOO = "GET query1.finance.yahoo.com/v1/finance/search";

const suggest = (...rows: [string, string, string][]) => ({
  QuotationCodeTable: {
    Data: rows.map(([Classify, Code, Name]) => ({ Classify, Code, Name })),
  },
});

async function search(query: string, replies: Replies) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { fetch } = replay(replies);
  const { results, isPartial } = await searchInstruments({ fetch }, query);
  const found = results.map((ref) =>
    [ref.kind, ref.market ?? "", ref.symbol, ref.name, ref.currency].join(" "),
  );
  return isPartial ? [...found, "不全"] : found;
}

test("同一个代码的股票和基金都列出来，指数和其他市场不列", async () => {
  const replies = {
    [EASTMONEY]: suggest(
      ["AStock", "000001", "平安银行"],
      ["Index", "000001", "上证指数"],
      ["OTCFUND", "000001", "华夏成长混合"],
      ["LSE", "0A2O", "LYFT INC"],
    ),
    [YAHOO]: { quotes: [] },
  };
  expect(await search("000001", replies)).toEqual([
    "stock CN 000001 平安银行 CNY",
    "fund CN 000001 华夏成长混合 CNY",
  ]);
});

test("代码完全一致的排在前面，同一个资产只出现一次并优先用中文名", async () => {
  const replies = {
    [EASTMONEY]: suggest(
      ["AStock", "600700", "*ST数码"],
      ["HK", "00700", "腾讯控股"],
      ["UsStock", "BRK_B", "伯克希尔哈撒韦-B"],
    ),
    [YAHOO]: {
      quotes: [
        { quoteType: "EQUITY", symbol: "0700.HK", exchange: "HKG", longname: "Tencent Holdings" },
        { quoteType: "EQUITY", symbol: "BRK-B", exchange: "NYQ", shortname: "Berkshire Hathaway" },
        { quoteType: "EQUITY", symbol: "AAPL.TO", exchange: "TOR", shortname: "APPLE CDR" },
      ],
    },
  };
  expect(await search("700.HK", replies)).toEqual([
    "stock HK 00700 腾讯控股 HKD",
    "stock CN 600700 *ST数码 CNY",
    "stock US BRK.B 伯克希尔哈撒韦-B USD",
  ]);
});

test("能搜到加密货币和现金", async () => {
  const replies = {
    [EASTMONEY]: suggest(["UsStock", "BTC", "灰度比特币迷你信托"]),
    [YAHOO]: {
      quotes: [
        { quoteType: "CRYPTOCURRENCY", symbol: "BTC-USD", shortname: "Bitcoin USD" },
        { quoteType: "CRYPTOCURRENCY", symbol: "UNI7083-USD", shortname: "Uniswap USD" },
        { quoteType: "FUTURE", symbol: "BTC=F", shortname: "Bitcoin Futures" },
      ],
    },
  };
  expect(await search("btc", replies)).toEqual([
    "stock US BTC 灰度比特币迷你信托 USD",
    "crypto  BTC Bitcoin USD",
    "crypto  UNI Uniswap USD",
  ]);
  const nothing = { [EASTMONEY]: { QuotationCodeTable: { Data: null } }, [YAHOO]: { quotes: [] } };
  expect(await search("人民币", nothing)).toEqual(["cash  CNY 人民币现金 CNY"]);
});

test("一个来源失败时用另一个的结果，都失败时报错", async () => {
  const replies = { [EASTMONEY]: suggest(["AStock", "600519", "贵州茅台"]) };
  expect(await search("600519", replies)).toEqual(["stock CN 600519 贵州茅台 CNY", "不全"]);
  await expect(search("600519", {})).rejects.toThrow("暂时搜索不了");
});

test("用中文搜索时不问 Yahoo，它不接受中文", async () => {
  const replies = { [EASTMONEY]: suggest(["AStock", "600519", "贵州茅台"]) };
  expect(await search("茅台", replies)).toEqual(["stock CN 600519 贵州茅台 CNY"]);
  await expect(search("茅台", {})).rejects.toThrow("暂时搜索不了");
  expect(await search("人民币", {})).toEqual(["cash  CNY 人民币现金 CNY", "不全"]);
});
