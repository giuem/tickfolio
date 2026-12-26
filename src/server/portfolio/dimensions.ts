import type { instruments } from "../db/schema";
import { categoryOf, isStablecoin } from "./category";

type Instrument = typeof instruments.$inferSelect;

/** 资产在哪个账户、是什么、是不是在 DeFi 仓位里。 */
export interface Placed {
  accountId: number;
  instrument: Instrument;
  inDefi: boolean;
}

/** 可以按哪些方式看分布。 */
export const DIMENSIONS = ["category", "account", "currency", "asset"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** 按资产看时，除了最大的几项，其余合成这一项。 */
export const OTHER = "other";
/** 加上“其他”正好 7 项，和 --series 的颜色数量一样。 */
export const TOP_ASSETS = 6;

const currencyNames = new Intl.DisplayNames("zh-CN", { type: "currency" });

/** 会受哪种货币的汇率影响。稳定币当作美元，其余的币虽然用美元报价，但不是美元资产。 */
function currencyOf({ kind, symbol, currency }: Instrument) {
  if (kind === "crypto") return isStablecoin(symbol) ? currencyNames.of("USD")! : "加密货币";
  return currencyNames.of(currency)!;
}

/** 每种方式下，一个资产归到哪一组。 */
export const groupKeys: Record<Dimension, (item: Placed) => string> = {
  category: ({ instrument, inDefi }) => categoryOf(instrument, inDefi),
  account: ({ accountId }) => String(accountId),
  currency: ({ instrument }) => currencyOf(instrument),
  // DeFi 仓位里的代币和直接持有的算在一起，才看得出一共押在一个资产上多少。
  asset: ({ instrument }) => String(instrument.id),
};

/** 组的名称。类别和币种的 key 就是名称。 */
export function groupLabel(
  dimension: Dimension,
  key: string,
  names: { account: Map<number, string>; asset: Map<number, Instrument> },
) {
  if (key === OTHER) return "其他";
  if (dimension === "account") return names.account.get(Number(key))!;
  if (dimension === "asset") return names.asset.get(Number(key))!.name;
  return key;
}
