import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { Decimal, decimalString } from "../decimal";
import { isMarket } from "../prices/sessions";
import { cashInstrument, toCurrency } from "./cash";
import { CredentialsError, RateLimitedError, TemporaryError } from "./errors";
import { parseJson, parseResponse, requestJson } from "./http";
import type {
  Context,
  InstrumentRef,
  PositionProvider,
  ProviderCashFlow,
  ProviderPosition,
} from "./types";

const HOST = "https://openapi.longbridge.com";
/** account.read：账户资产、持仓和资金流水，只读。 */
const SCOPE = "6";
/** 令牌有效期实测是 14 天。提前几天刷新，期间遇到故障还有机会重试。 */
const REFRESH_BEFORE = 3 * 24 * 3_600_000;
/** 资金流水一次最多返回这么多条。 */
const MAX_FLOWS = 10_000;

const credentials = z.object({
  clientId: z.string(),
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresAt: z.iso.datetime(),
});
type Credentials = z.infer<typeof credentials>;

const tokenResponse = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  expires_in: z.coerce.number().positive(),
});
/** 出现这些错误时重试没有用，只能重新授权。 */
const revoked = new Set(["invalid_grant", "invalid_client", "unauthorized_client"]);

async function requestToken(
  fetchToken: typeof fetch,
  clientId: string,
  params: Record<string, string>,
): Promise<Credentials> {
  const { body } = await requestJson({ fetch: fetchToken }, `${HOST}/oauth2/token`, {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId, ...params }),
  });
  const { error } = z.object({ error: z.string().optional() }).catch({}).parse(body);
  if (error && revoked.has(error)) {
    throw new CredentialsError("长桥的授权已失效，请重新连接。");
  }
  if (error) throw new TemporaryError(`长桥没有返回令牌（${error}）。`);
  // 刷新时如果没有给新的 refresh token，原来的继续有效。
  const merged = { refresh_token: params.refresh_token, ...(body as object) };
  const token = parseResponse(tokenResponse, merged, "长桥令牌");
  return {
    clientId,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: new Date(Date.now() + token.expires_in * 1000).toISOString(),
  };
}

const memberId = z.string().regex(/^[1-9]\d*$/);
const channel = z.string().trim().min(1).optional().catch(undefined);
const tokenOwner = z.object({ member_id: memberId, account_channel: channel });

/** 旧的令牌把用户编号写在 sub 里，内容是一段 JSON。现在的 sub 是普通文字。 */
function parseOwner(sub: string) {
  try {
    return tokenOwner.safeParse(parseJson(sub)).data;
  } catch {
    return undefined;
  }
}

const tokenClaims = z.object({
  mid: memberId.optional().catch(undefined),
  ac: channel,
  sub: z.string().transform(parseOwner).optional().catch(undefined),
});

/**
 * 接口不返回账户编号，但 access token 是 JWT，里面有用户编号，官方 SDK 和命令行工具也这样读。
 * 同一个用户的模拟账户和真实账户用渠道区分，lb 是默认的渠道。读不出来时为空，不影响更新。
 */
function accountIdsOf({ accessToken }: Credentials) {
  try {
    const payload = Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString();
    const { mid, ac, sub } = tokenClaims.parse(parseJson(payload));
    const member = mid ?? sub?.member_id;
    const via = ac ?? sub?.account_channel ?? "lb";
    if (!member) return [];
    return [via === "lb" ? member : `${member}/${via}`];
  } catch {
    return [];
  }
}

function toError(code: string) {
  if (code.startsWith("401")) return new CredentialsError("长桥的授权已失效，请重新连接。");
  if (code === "403308") {
    return new CredentialsError("没有读取长桥账户的权限，请重新连接并勾选账户权限。");
  }
  if (code.startsWith("429") || code === "301606") {
    return new RateLimitedError("长桥请求过于频繁。", new Date(Date.now() + 60_000));
  }
  return new TemporaryError(`长桥返回了错误（${code}）。`);
}

async function call<T>(
  { credentials: { accessToken }, ...ctx }: Context<Credentials>,
  path: string,
  what: string,
  schema: z.ZodType<T>,
  { language = "zh-CN", ...init }: { language?: string; method?: string; body?: string } = {},
): Promise<T> {
  const { body } = await requestJson(ctx, `${HOST}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${accessToken}`,
      "accept-language": language,
      "content-type": "application/json",
    },
  });
  const { code } = parseResponse(z.object({ code: z.string() }), body, what);
  if (code !== "0") throw toError(code);
  return parseResponse(z.object({ data: schema }), body, what).data;
}

const list = <T extends z.ZodType>(item: T) => z.object({ list: z.array(item) });
/** 没有内容时返回 null。 */
const nested = <T extends z.ZodType>(item: T) =>
  z
    .array(item)
    .nullish()
    .transform((items) => items ?? []);
/** 部分字段没有数据时是空字符串。 */
const optionalDecimal = z.union([z.literal("").transform(() => undefined), decimalString]);
/** 0 表示还没有价格。 */
const price = optionalDecimal.transform((value) => (value?.isZero() ? undefined : value));

const balances = list(
  z.object({
    net_assets: optionalDecimal,
    currency: z.string(),
    cash_infos: nested(
      z.object({ currency: z.string(), available_cash: decimalString, frozen_cash: decimalString }),
    ),
  }),
).refine(({ list }) => list.length === 1, "应该只有一个账户");

const security = z.object({
  symbol: z.string(),
  symbol_name: z.string(),
  currency: z.string(),
  quantity: decimalString,
});
const stockChannels = list(z.object({ stock_info: nested(security) }));

const fundChannels = list(
  z.object({
    fund_info: nested(
      z
        .object({
          // 文档的两个版本里字段名不同，后一种写成 UT/FD/HK0000447943。
          symbol: z.string().optional(),
          counter_id: z.string().optional(),
          symbol_name: z.string(),
          currency: z.string(),
          holding_units: optionalDecimal,
          current_net_asset_value: price,
        })
        .transform((fund, ctx) => {
          const isin = (fund.symbol ?? fund.counter_id)?.split("/").at(-1);
          if (isin) return { ...fund, isin };
          ctx.addIssue({ code: "custom", message: "缺少基金代码" });
          return z.NEVER;
        }),
    ),
  }),
);

const quotes = z.object({
  secu_quote: z.array(
    z.object({
      symbol: z.string(),
      last_done: price,
      option_extend: z.object({ contract_multiplier: decimalString }).nullish(),
    }),
  ),
});

function toInstrument({ symbol, symbol_name, currency }: z.infer<typeof security>): InstrumentRef {
  const base = { name: symbol_name, currency: toCurrency(currency) };
  // 例如 AAPL230317P160000.US，行权价乘过 1000。转成通用的 OCC 代码 AAPL230317P00160000。
  const option = /^(.+\d{6}[CP])(\d+)\.US$/.exec(symbol);
  if (option) {
    const [, contract, strike] = option as unknown as [string, string, string];
    return { ...base, kind: "option", market: "US", symbol: contract + strike.padStart(8, "0") };
  }
  const [, code, region] = (/^(.+)\.([A-Z]+)$/.exec(symbol) ?? []) as (string | undefined)[];
  if (!code || !region) throw new TemporaryError(`无法识别的长桥证券代码：${symbol}`);
  switch (region) {
    case "HK":
      return { ...base, kind: "stock", market: "HK", symbol: code.padStart(5, "0") };
    case "SH":
    case "SZ":
      return { ...base, kind: "stock", market: "CN", symbol: code };
    default:
      return { ...base, kind: "stock", market: region, symbol: code };
  }
}

/** 期权和新加坡股票没有别的行情源，要向长桥要价格。 */
const needsQuote = ({ kind, market }: InstrumentRef) => kind !== "stock" || !isMarket(market!);

/** 期权行情默认没有权限（301604）。取不到时返回空结果，数量照常更新，价格沿用上一次的。 */
async function loadQuotes(ctx: Context<Credentials>, path: string, symbols: string[]) {
  if (symbols.length === 0) return [];
  try {
    const body = JSON.stringify({ symbol: symbols });
    return (await call(ctx, path, "长桥行情", quotes, { method: "POST", body })).secu_quote;
  } catch (error) {
    if (!(error instanceof TemporaryError)) throw error;
    console.warn("没有取到长桥行情", error.message);
    return [];
  }
}

async function loadSecurities(ctx: Context<Credentials>) {
  const { list } = await call(ctx, "/v1/asset/stock", "长桥股票持仓", stockChannels);
  const items = list
    .flatMap((channel) => channel.stock_info)
    .map((item) => ({ ...item, instrument: toInstrument(item) }));
  const symbolsOf = (kind: InstrumentRef["kind"]) =>
    items
      .filter(({ instrument }) => instrument.kind === kind && needsQuote(instrument))
      .map(({ symbol }) => symbol);
  const found = [
    ...(await loadQuotes(ctx, "/v1/quote/options/quotes", symbolsOf("option"))),
    ...(await loadQuotes(ctx, "/v1/quote/quotes", symbolsOf("stock"))),
  ];
  const quoteOf = new Map(found.map((quote) => [quote.symbol, quote]));
  return items.map(({ symbol, quantity, instrument }) => {
    const quote = quoteOf.get(symbol);
    // 美股期权一张通常是 100 股，拆股后的特殊合约以行情里的乘数为准。
    const multiplier = quote?.option_extend?.contract_multiplier ?? 100;
    return {
      instrument,
      quantity: instrument.kind === "option" ? quantity.times(multiplier) : quantity,
      price: quote?.last_done,
    };
  });
}

async function loadFunds(ctx: Context<Credentials>) {
  const { list } = await call(ctx, "/v1/asset/fund", "长桥基金持仓", fundChannels);
  return list
    .flatMap((channel) => channel.fund_info)
    .map((fund): ProviderPosition => ({
      instrument: {
        kind: "fund",
        market: "LONGBRIDGE",
        symbol: fund.isin,
        name: fund.symbol_name,
        currency: toCurrency(fund.currency),
      },
      quantity: fund.holding_units ?? new Decimal(0),
      price: fund.current_net_asset_value,
    }));
}

const cashFlow = z.object({
  transaction_flow_name: z.string(),
  balance: decimalString,
  currency: z.string(),
  business_time: z.string().regex(/^\d+$/),
});

/**
 * 从新到旧的全部流水，时间单位是秒，包含两端。
 * 接口不理会 page 和 size，每一页都返回全部记录，所以不能翻页。达到上限时把时间分成两段再取。
 */
async function loadCashFlows(
  ctx: Context<Credentials>,
  from: number,
  to: number,
): Promise<z.infer<typeof cashFlow>[]> {
  const params = new URLSearchParams({
    start_time: String(from),
    end_time: String(to),
    page: "1",
    size: String(MAX_FLOWS),
  });
  const path = `/v1/asset/cashflow?${params}`;
  const { list: rows } = await call(ctx, path, "长桥资金流水", list(cashFlow), { language: "en" });
  if (rows.length < MAX_FLOWS) return rows;
  if (from >= to) throw new TemporaryError("长桥没有返回完整的资金流水。");
  const middle = Math.floor((from + to) / 2);
  return [
    ...(await loadCashFlows(ctx, middle + 1, to)),
    ...(await loadCashFlows(ctx, from, middle)),
  ];
}

/**
 * 流水里的 direction 和 business_type 分不出入金和分红，只能看名称。
 * 长桥没有公布完整的名称列表，这里覆盖公开资料里见过的写法，例如 Cash Deposit 和 Cancel Withdrawal。
 */
function isTransfer({ transaction_flow_name: name }: z.infer<typeof cashFlow>) {
  return (
    /\bdeposit|\bwithdraw|存入资金|现金取款/i.test(name) && !/fee|charge|interest|tax/i.test(name)
  );
}

/** 长桥不提供流水号，用时间、币种和金额代替。完全相同的几条按顺序编号。 */
function toCashFlows(rows: z.infer<typeof cashFlow>[]) {
  const seen = new Map<string, number>();
  return rows.filter(isTransfer).map((row): ProviderCashFlow => {
    const key = [row.business_time, row.currency, row.balance].join("/");
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    return {
      externalId: `${key}/${index}`,
      occurredAt: new Date(Number(row.business_time) * 1000),
      instrument: cashInstrument(row.currency),
      amount: row.balance,
    };
  });
}

export const longbridge: PositionProvider<Credentials> = {
  id: "longbridge",
  name: "长桥",
  help: "跳转到长桥登录并授权，完成后自动返回。只需要账户的读取权限，授权到期会自动续期。",
  auth: {
    type: "oauth",
    schema: credentials,
    async authorize({ redirectUri, state, fetch }) {
      // 授权时的回调地址必须和注册时一致，所以每次授权都按当时的地址注册。
      const { body } = await requestJson({ fetch }, `${HOST}/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          // 显示在长桥的授权页上。
          client_name: "Portfolio Tracker",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      });
      const { client_id: clientId } = parseResponse(
        z.object({ client_id: z.string() }),
        body,
        "长桥客户端注册",
      );
      const verifier = randomBytes(32).toString("base64url");
      const url = new URL(`${HOST}/oauth2/authorize`);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: SCOPE,
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      return { url: url.href, pending: { clientId, verifier } };
    },
    exchange({ code, redirectUri, pending, fetch }) {
      return requestToken(fetch, pending.clientId!, {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: pending.verifier!,
      });
    },
    needsRefresh({ expiresAt }, now) {
      return Date.parse(expiresAt) - now.getTime() < REFRESH_BEFORE;
    },
    refresh({ clientId, refreshToken }, { fetch }) {
      return requestToken(fetch, clientId, {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });
    },
  },
  schedule: { every: 60, minInterval: 1 },

  // 长桥要求两次调用至少间隔 0.02 秒，所以逐个请求。
  async fetchPositions(ctx) {
    // 不指定币种时每个币种返回一条，内容重复。
    const { list } = await call(ctx, "/v1/asset/account?currency=USD", "长桥账户资产", balances);
    const account = list[0]!;
    // 待结算资金已经算在可用资金里。官方示例里这样相加，按汇率换算后正好等于 total_cash。
    const cash = account.cash_infos.map((info): ProviderPosition => ({
      instrument: cashInstrument(info.currency),
      quantity: info.available_cash.plus(info.frozen_cash),
    }));
    const securities = await loadSecurities(ctx);
    const funds = await loadFunds(ctx);
    const unpriced = securities.filter((item) => needsQuote(item.instrument) && !item.price);
    const symbols = unpriced.map((item) => item.instrument.symbol).join("、");
    return {
      accountIds: accountIdsOf(ctx.credentials),
      positions: [...cash, ...securities, ...funds],
      reportedTotal: account.net_assets && {
        amount: account.net_assets,
        currency: toCurrency(account.currency),
      },
      warnings: symbols ? [`没有取到 ${symbols} 的最新价格，可能是没有在长桥开通期权行情。`] : [],
    };
  },

  async fetchCashFlows(ctx, { from, to }) {
    const rows = await loadCashFlows(
      ctx,
      Math.ceil(from.getTime() / 1000),
      Math.floor(to.getTime() / 1000),
    );
    return toCashFlows(rows);
  },
};
