import type { InstrumentRef } from "./types";

/** 券商把离岸人民币写成 CNH。汇率表里只有在岸人民币，两者相差很小，都按它计算。 */
export const toCurrency = (code: string) => (code === "CNH" ? "CNY" : code);
const currencyNames = new Intl.DisplayNames("zh-CN", { type: "currency" });

/** 券商账户里的现金。 */
export function cashInstrument(code: string): InstrumentRef {
  const currency = toCurrency(code);
  return { kind: "cash", symbol: currency, name: `${currencyNames.of(currency)}现金`, currency };
}
