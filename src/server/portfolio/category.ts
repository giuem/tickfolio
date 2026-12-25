import type { instruments } from "../db/schema";

/** 与美元等价的代币，按现金展示。 */
const STABLECOINS = new Set(
  "USDT USDC DAI USDS USDE FDUSD TUSD PYUSD BUSD USDP GUSD USDD RLUSD USD1 USDGO".split(" "),
);

const stockCategories = { US: "美股", HK: "港股", CN: "A 股" } as const;

/** 债券、国库券和贵金属没有单独的类型，记成股票，用 market 区分。 */
const NOT_STOCKS = new Set(["BOND", "BILL", "CMDTY"]);

export type Category =
  | (typeof stockCategories)[keyof typeof stockCategories]
  | "其他股票"
  | "期权"
  | "基金"
  | "加密货币"
  | "DeFi"
  | "现金"
  | "其他";

type Instrument = Pick<typeof instruments.$inferSelect, "market" | "symbol"> & { kind: string };

/** 资产在页面上归到哪一类。DeFi 仓位里的代币不论是什么，都归 DeFi。 */
export function categoryOf({ kind, market, symbol }: Instrument, inDefi: boolean): Category {
  if (inDefi) return "DeFi";
  switch (kind) {
    case "stock":
      if (NOT_STOCKS.has(market)) return "其他";
      return stockCategories[market as keyof typeof stockCategories] ?? "其他股票";
    case "fund":
      return "基金";
    case "option":
      return "期权";
    case "crypto":
      return STABLECOINS.has(symbol.toUpperCase()) ? "现金" : "加密货币";
    case "cash":
      return "现金";
    default:
      return "其他";
  }
}
