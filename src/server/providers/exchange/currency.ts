import type { InstrumentRef } from "../types";

/** 只列交易所支持的法币。完整的 ISO 4217 名单里，RON、SOS 等和代币重名。 */
const FIAT = new Set(
  "USD EUR GBP AUD CAD CHF JPY CNY HKD SGD KRW INR IDR THB VND PHP TRY BRL MXN ARS PLN AED SAR RUB UAH ZAR".split(
    " ",
  ),
);

/** 交易所里的币种对应的资产。平台自己的包装名要先还原成标准代码。 */
export function currencyRef(symbol: string): InstrumentRef {
  return FIAT.has(symbol)
    ? { kind: "cash", symbol, name: symbol, currency: symbol }
    : { kind: "crypto", symbol, name: symbol, currency: "USD" };
}
