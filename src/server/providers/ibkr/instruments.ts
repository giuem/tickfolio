import { z } from "zod";
import { type Decimal, decimalString } from "../../decimal";
import { toCurrency } from "../cash";
import { TemporaryError } from "../errors";
import type { InstrumentRef } from "../types";

/** 持仓和资产转移共有的字段，用来认出是哪个资产。 */
export const contractFields = {
  assetCategory: z.string(),
  symbol: z.string(),
  description: z.string(),
  currency: z.string(),
  listingExchange: z.string(),
  multiplier: decimalString,
};
export type Contract = z.infer<z.ZodObject<typeof contractFields>>;

const US = new Set(["NYSE", "NASDAQ", "ARCA", "AMEX", "BATS", "IEX", "PINK"]);
/** 沪股通、科创板、深股通和创业板。 */
const CN = new Set(["SEHKNTL", "SEHKSTAR", "SEHKSZSE", "CHINEXT"]);

function listing({ symbol, listingExchange }: Contract) {
  if (US.has(listingExchange)) return { market: "US", symbol: symbol.replace(" ", ".") };
  if (listingExchange === "SEHK") return { market: "HK", symbol: symbol.padStart(5, "0") };
  if (CN.has(listingExchange)) return { market: "CN", symbol };
  return { market: listingExchange, symbol };
}

/** 美股期权的代码是定长的，标的后面用空格补齐，例如 "AAPL  261218C00250000"。 */
const compactOption = (symbol: string) => symbol.replace(/^(\w+) +(\d{6}[CP]\d{8})$/, "$1$2");

/**
 * 把合约对应到资产，以及一份合约等于多少单位的资产。
 * 期货每天结算进现金，差价合约只有盈亏算资产，它们的市值都是名义价值，所以返回 undefined。
 */
export function toInstrument(
  contract: Contract,
): { instrument: InstrumentRef; units?: Decimal } | undefined {
  const { assetCategory, description: name, multiplier } = contract;
  const currency = toCurrency(contract.currency);
  switch (assetCategory) {
    case "STK":
      return { instrument: { kind: "stock", ...listing(contract), name, currency } };
    case "OPT":
    case "FOP":
    case "WAR":
    case "IOPT": {
      const market = currency === "USD" ? "US" : listing(contract).market;
      const symbol = compactOption(contract.symbol);
      return { instrument: { kind: "option", market, symbol, name, currency }, units: multiplier };
    }
    case "CRYPTO": {
      // 例如 BTC.USD-PAXOS。
      const symbol = contract.symbol.split(".")[0]!;
      return { instrument: { kind: "crypto", symbol, name, currency } };
    }
    case "FUND":
    case "BOND":
    case "BILL":
    case "CMDTY": {
      // 债券和贵金属没有行情源，按报表的价格估值。
      const kind = assetCategory === "FUND" ? "fund" : "other";
      const { symbol } = contract;
      return { instrument: { kind, market: assetCategory, symbol, name, currency } };
    }
    case "FUT":
    case "FSFOP":
    case "FSOPT":
    case "CFD":
    case "FXCFD":
      return undefined;
    default:
      throw new TemporaryError(
        `IBKR 账户里有还不支持的资产类别 ${assetCategory}（${contract.symbol}）。`,
      );
  }
}

/** 分红和预扣税来自哪只股票或基金。不是这两类，或者缺少字段时不关联。 */
export function dividendPayer(row: Partial<Record<keyof Contract, unknown>>) {
  if (row.assetCategory !== "STK" && row.assetCategory !== "FUND") return undefined;
  const contract = z.object(contractFields).safeParse(row);
  if (!contract.success) return undefined;
  const { kind, market, symbol } = toInstrument(contract.data)!.instrument;
  return { kind, market, symbol };
}
