import { expect, test } from "vite-plus/test";
import { categoryOf } from "./category";

test.each([
  ["stock", "US", "AAPL", "美股"],
  ["stock", "HK", "00700", "港股"],
  ["stock", "CN", "600519", "A 股"],
  ["stock", "SG", "D05", "其他股票"],
  ["stock", "BOND", "T 4 02/15/34", "其他"],
  ["fund", "CN", "000961", "基金"],
  ["fund", "CUSTOM", "1", "基金"],
  ["crypto", "", "BTC", "加密货币"],
  ["crypto", "", "USDT", "稳定币"],
  ["crypto", "", "USDGO", "稳定币"],
  ["crypto", "base", "USDC", "稳定币"],
  ["cash", "", "HKD", "现金"],
  ["option", "US", "AAPL 270115C00300000", "期权"],
  ["other", "CUSTOM", "1", "其他"],
])("%s %s %s 归到%s", (kind, market, symbol, category) => {
  expect(categoryOf({ kind, market, symbol }, false)).toBe(category);
  expect(categoryOf({ kind, market, symbol }, true)).toBe("DeFi");
});
