import type { Currency } from "./format";

/** 页头上的货币单位和隐藏金额。 */
export interface DisplaySettings {
  currency: Currency;
  hidden: boolean;
}

const NAME = "tickfolio_display";
const YEAR = 365 * 24 * 60 * 60;

const HIDE_DUST = "tickfolio_hide_dust";

/** 服务端传请求头里的 Cookie，浏览器传 document.cookie。 */
export function parseDisplay(cookies = ""): DisplaySettings {
  const found = new RegExp(`(?:^|; *)${NAME}=(USD|CNY|HKD)\\.([01])(?:;|$)`).exec(cookies);
  return { currency: (found?.[1] ?? "USD") as Currency, hidden: found?.[2] === "1" };
}

export const serializeDisplay = ({ currency, hidden }: DisplaySettings) =>
  `${NAME}=${currency}.${hidden ? 1 : 0}; Path=/; Max-Age=${YEAR}; SameSite=Lax`;

/** 持仓页是否隐藏小额资产，默认隐藏。 */
export const parseHideDust = (cookies = "") =>
  !new RegExp(`(?:^|; *)${HIDE_DUST}=0(?:;|$)`).test(cookies);

export const serializeHideDust = (hideDust: boolean) =>
  `${HIDE_DUST}=${hideDust ? 1 : 0}; Path=/; Max-Age=${YEAR}; SameSite=Lax`;
