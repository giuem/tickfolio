import { z } from "zod";
import { TemporaryError } from "../providers/errors";
import { parseResponse, requestJson } from "../providers/http";
import type { InstrumentRef } from "../providers/types";
import type { SourceContext } from "./types";

type SearchContext = Pick<SourceContext, "fetch" | "signal">;

const LIMIT = 10;
const headers = { "user-agent": "Mozilla/5.0" };

const stock = (market: "US" | "HK" | "CN", symbol: string, name: string): InstrumentRef => ({
  kind: "stock",
  market,
  symbol,
  name,
  currency: { US: "USD", HK: "HKD", CN: "CNY" }[market],
});

const suggestions = z.object({
  QuotationCodeTable: z.object({
    Data: z
      .array(z.object({ Classify: z.string(), Code: z.string(), Name: z.string() }))
      .nullable(),
  }),
});

/** 东方财富能按中文名搜索 A 股、港股、美股和场外基金。 */
async function searchEastmoney(ctx: SearchContext, query: string): Promise<InstrumentRef[]> {
  const url = new URL("https://searchapi.eastmoney.com/api/suggest/get");
  // 它把美股代码里的点写成下划线，例如 BRK_B。
  const input = query.replace(/^([a-z]+)[.-]([a-z])$/i, "$1_$2");
  url.search = new URLSearchParams({ input, type: "14", count: "20" }).toString();
  const { body } = await requestJson(ctx, url, { headers });
  const rows = parseResponse(suggestions, body, "东方财富搜索").QuotationCodeTable.Data ?? [];
  return rows.flatMap(({ Classify, Code, Name }) => {
    switch (Classify) {
      case "AStock":
      case "NEEQ":
      // 场内基金和股票一样交易。
      case "Fund":
        return [stock("CN", Code, Name)];
      case "HK":
        return [stock("HK", Code, Name)];
      case "UsStock":
        return [stock("US", Code.replace("_", "."), Name)];
      case "OTCFUND":
        return [{ kind: "fund", market: "CN", symbol: Code, name: Name, currency: "CNY" }];
      default:
        return [];
    }
  });
}

const quotes = z.object({
  quotes: z.array(
    z.object({
      quoteType: z.string(),
      symbol: z.string(),
      exchange: z.string().optional(),
      shortname: z.string().optional(),
      longname: z.string().optional(),
    }),
  ),
});

const usExchanges = new Set(["NMS", "NGM", "NCM", "NYQ", "ASE", "PCX", "BTS"]);

/** Yahoo 用来找加密货币，东方财富不可用时也用它找股票。它只认代码和英文名。 */
async function searchYahoo(ctx: SearchContext, query: string): Promise<InstrumentRef[]> {
  const url = new URL("https://query1.finance.yahoo.com/v1/finance/search");
  url.search = new URLSearchParams({ q: query, quotesCount: "10", newsCount: "0" }).toString();
  const { body } = await requestJson(ctx, url, { headers });
  const rows = parseResponse(quotes, body, "Yahoo 搜索").quotes;
  return rows.flatMap(({ quoteType, symbol, exchange = "", shortname, longname }) => {
    const name = longname ?? shortname ?? symbol;
    if (quoteType === "CRYPTOCURRENCY") {
      // 代码重复的币后面带一串编号，例如 UNI7083-USD。
      const code = /^([A-Z0-9]*?[A-Z])(\d{3,})?-USD$/.exec(symbol)?.[1];
      return code
        ? [{ kind: "crypto", symbol: code, name: name.replace(/ USD$/, ""), currency: "USD" }]
        : [];
    }
    if (quoteType !== "EQUITY" && quoteType !== "ETF") return [];
    const [code, suffix] = symbol.split(".") as [string, string?];
    if (suffix === "HK") return [stock("HK", code.padStart(5, "0"), name)];
    if (suffix === "SS" || suffix === "SZ") return [stock("CN", code, name)];
    return usExchanges.has(exchange) ? [stock("US", symbol.replace("-", "."), name)] : [];
  });
}

const cash = [
  ["CNY", "人民币现金", "人民币"],
  ["USD", "美元现金", "美元"],
  ["HKD", "港元现金", "港元 港币"],
  ["EUR", "欧元现金", "欧元"],
  ["GBP", "英镑现金", "英镑"],
  ["JPY", "日元现金", "日元"],
  ["SGD", "新加坡元现金", "新加坡元 新币"],
  ["AUD", "澳元现金", "澳元"],
  ["CAD", "加元现金", "加元"],
  ["CHF", "瑞士法郎现金", "瑞士法郎"],
] as const;

function searchCash(query: string): InstrumentRef[] {
  return cash
    .filter(
      ([code, name, aliases]) =>
        code === query.toUpperCase() ||
        name.includes(query) ||
        aliases.split(" ").some((alias) => query.includes(alias)),
    )
    .map(([symbol, name]) => ({ kind: "cash", symbol, name, currency: symbol }));
}

const identity = ({ kind, market, symbol }: InstrumentRef) => `${kind}:${market ?? ""}:${symbol}`;

/** 按代码或名称搜索资产。代码完全一致的排在前面。有来源失败时 isPartial 为真，都失败时抛错。 */
export async function searchInstruments(
  ctx: SearchContext,
  query: string,
): Promise<{ results: InstrumentRef[]; isPartial: boolean }> {
  const text = query.trim().replace(/\.(hk|sh|ss|sz|us)$/i, "");
  if (!text) return { results: [], isPartial: false };
  // Yahoo 不接受中文，会返回 400。
  const sources = /\p{Script=Han}/u.test(text) ? [searchEastmoney] : [searchEastmoney, searchYahoo];
  const results = await Promise.allSettled(sources.map((search) => search(ctx, text)));
  const found = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  const matchedCash = searchCash(text);
  if (errors.length === results.length && matchedCash.length === 0) {
    throw new TemporaryError("暂时搜索不了，请稍后再试。", { cause: new AggregateError(errors) });
  }
  for (const error of errors) console.warn("有一个搜索来源失败", error);
  // 同一个资产保留先出现的，所以有中文名时用中文名。
  const unique = new Map<string, InstrumentRef>();
  for (const ref of [...matchedCash, ...found]) {
    if (!unique.has(identity(ref))) unique.set(identity(ref), ref);
  }
  const isExact = (ref: InstrumentRef) =>
    ref.symbol.replace(/^0+/, "") === text.toUpperCase().replace(/^0+/, "");
  const ranked = [...unique.values()].toSorted((a, b) => Number(isExact(b)) - Number(isExact(a)));
  return { results: ranked.slice(0, LIMIT), isPartial: errors.length > 0 };
}
