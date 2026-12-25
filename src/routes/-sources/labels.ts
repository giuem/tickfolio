import type { InstrumentRef } from "~/server/providers/types";

const HOUR = 3_600_000;

/** 更新间隔，单位是毫秒。为空表示只手动更新。 */
export function intervalLabel(interval: number | undefined) {
  if (interval === undefined) return "只手动更新";
  if (interval === 24 * HOUR) return "每天一次";
  if (interval === HOUR) return "每小时";
  return interval > HOUR ? `每 ${interval / HOUR} 小时` : `每 ${interval / 60_000} 分钟`;
}

const markets: Record<string, string> = { US: "美股", HK: "港股", CN: "A 股" };
const kinds: Record<InstrumentRef["kind"], string> = {
  stock: "股票",
  fund: "基金",
  crypto: "加密货币",
  cash: "现金",
  option: "期权",
  other: "自定义资产",
  index: "指数",
};

/** 名称下面的说明，例如“A 股 · 600519”。 */
export function assetDetail({ kind, market, symbol }: InstrumentRef) {
  if (kind === "other") return kinds.other;
  const category = (kind === "stock" && markets[market ?? ""]) || kinds[kind];
  return `${category} · ${symbol}`;
}

/** 页面上区分资产用的键。 */
export const assetKey = ({ kind, market, symbol, contractAddress }: InstrumentRef) =>
  [kind, market ?? "", symbol, contractAddress ?? ""].join("/");
