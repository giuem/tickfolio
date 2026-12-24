import { createHmac } from "node:crypto";
import { z } from "zod";
import { decimalString, type Decimal } from "../decimal";
import { TemporaryError } from "./errors";
import {
  createClient,
  type Exchange,
  ExchangeError,
  readPages,
  warnPermissions,
} from "./exchange/client";
import { currencyRef } from "./exchange/currency";
import { parseResponse, requestJson } from "./http";
import type { Context, PositionProvider, ProviderCashFlow, ProviderPosition } from "./types";

const ORIGIN = "https://openapi.okx.com";
const PAGE_SIZE = 100;

const text = z.string().trim().min(1);
const credentials = z.object({ apiKey: text, secretKey: text, passphrase: text });
type Credentials = z.infer<typeof credentials>;

const errorBody = z.object({ code: z.string(), msg: z.string() });
const timeBody = z.object({ data: z.tuple([z.object({ ts: z.string().transform(Number) })]) });

export const okxExchange: Exchange<Credentials> = {
  name: "OKX",
  // 用到的接口里，除双币赢外最严的是 2 秒 5 次。
  interval: 400,
  sign(url, now, { apiKey, secretKey, passphrase }) {
    const timestamp = now.toISOString();
    const payload = `${timestamp}GET${url.pathname}${url.search}`;
    return {
      "OK-ACCESS-KEY": apiKey,
      "OK-ACCESS-SIGN": createHmac("sha256", secretKey).update(payload).digest("base64"),
      "OK-ACCESS-TIMESTAMP": timestamp,
      "OK-ACCESS-PASSPHRASE": passphrase,
    };
  },
  async serverTime(ctx) {
    const { body } = await requestJson(ctx, `${ORIGIN}/api/v5/public/time`);
    return parseResponse(timeBody, body, "OKX 时间").data[0].ts;
  },
  readError(body) {
    const { data } = errorBody.safeParse(body);
    return data && data.code !== "0" ? { code: data.code, message: data.msg } : undefined;
  },
  rejections: {
    "50011": "rate",
    "50040": "rate",
    "50051": "region",
    "50100": "key",
    "50101": "key",
    "50102": "clock",
    "50105": "key",
    "50110": "ip",
    "50111": "key",
    "50113": "key",
    "50114": "key",
    "50119": "key",
    "50120": "permission",
    "50121": "region",
  },
};

type Query = Record<string, string>;

function connect(ctx: Context<Credentials>) {
  const send = createClient(okxExchange, ctx);

  async function list<T>(path: string, item: z.ZodType<T>, query: Query = {}, interval?: number) {
    const url = new URL(path, ORIGIN);
    url.search = new URLSearchParams(query).toString();
    const body = await send(url, interval);
    return parseResponse(z.object({ data: z.array(item) }), body, `OKX 接口 ${path} `).data;
  }

  return {
    list,
    /** 只返回一条数据的接口。 */
    async single<T>(path: string, item: z.ZodType<T>, query?: Query) {
      const [first] = await list(path, item, query);
      if (!first) throw new TemporaryError(`OKX 接口 ${path} 没有返回数据。`);
      return first;
    },
    /** 从新到旧逐页读取。before 返回“比这条更早”的查询参数。 */
    pages<T>(
      path: string,
      item: z.ZodType<T>,
      query: Query,
      idOf: (item: T) => string,
      before: (last: T) => Query,
      interval?: number,
    ) {
      return readPages<T>(PAGE_SIZE, idOf, (last) =>
        list(path, item, { ...query, limit: `${PAGE_SIZE}`, ...(last && before(last)) }, interval),
      );
    },
  };
}

type Okx = ReturnType<typeof connect>;

/** 和原币 1:1 兑换的包装币。收益另外发放，不体现在兑换比例上。 */
const WRAPPED: Record<string, string> = { BETH: "ETH", OKSOL: "SOL", OKUSD: "USDT" };
const instrumentOf = (ccy: string) => currencyRef(WRAPPED[ccy] ?? ccy);
const holding = (ccy: string, quantity: Decimal): ProviderPosition => ({
  instrument: instrumentOf(ccy),
  quantity,
});

const amount = z.object({ ccy: z.string(), amt: decimalString });
const time = z.string().regex(/^\d+$/).transform(Number);

const tradingBalance = z.object({
  details: z.array(z.object({ ccy: z.string(), eq: decimalString, eqUsd: decimalString })),
});

/** eq 是币种权益，已经包含合约和杠杆的未实现盈亏、交易机器人占用和负债，欠款时为负。 */
async function tradingAccount(okx: Okx) {
  const { details } = await okx.single("/api/v5/account/balance", tradingBalance);
  return details.map(({ ccy, eq, eqUsd }): ProviderPosition => {
    const position = holding(ccy, eq);
    const priced = position.instrument.kind === "crypto" && !WRAPPED[ccy];
    if (!priced || eq.isZero() || eqUsd.isZero()) return position;
    return { ...position, price: eqUsd.div(eq) };
  });
}

const fundingBalance = z.object({ ccy: z.string(), bal: decimalString });

async function fundingAccount(okx: Okx) {
  const balances = await okx.list("/api/v5/asset/balances", fundingBalance);
  return balances.map(({ ccy, bal }) => holding(ccy, bal));
}

async function simpleEarn(okx: Okx) {
  try {
    const balances = await okx.list("/api/v5/finance/savings/balance", amount);
    return balances.map(({ ccy, amt }) => holding(ccy, amt));
  } catch (error) {
    // 58002：从未开通过活期赚币。
    if (error instanceof ExchangeError && error.code === "58002") return [];
    throw error;
  }
}

const earnOrder = z.object({ investData: z.array(amount) });

/** 链上赚币，活期和定期都在这里。只算本金，收益到账后才计入余额。 */
async function onChainEarn(okx: Okx) {
  const orders = await okx.list("/api/v5/finance/staking-defi/orders-active", earnOrder);
  return orders.flatMap(({ investData }) => investData.map(({ ccy, amt }) => holding(ccy, amt)));
}

const stakingOrder = z.object({
  type: z.enum(["purchase", "redeem"]),
  amt: decimalString,
  redeemingAmt: z.literal("").or(decimalString),
  requestTime: time,
});

/** BETH 和 OKSOL 已经在交易账户和资金账户里，这里只补上正在申购或赎回、两边都没有的部分。 */
async function stakingInTransit(okx: Okx, product: "eth" | "sol") {
  const positions: ProviderPosition[] = [];
  const pages = okx.pages(
    `/api/v5/finance/staking-defi/${product}/purchase-redeem-history`,
    stakingOrder,
    { status: "pending" },
    ({ type, amt, requestTime }) => `${type}:${requestTime}:${amt.toString()}`,
    ({ requestTime }) => ({ after: `${requestTime + 1}` }),
  );
  for await (const orders of pages) {
    for (const { type, amt, redeemingAmt } of orders) {
      const quantity = type === "redeem" ? redeemingAmt || amt : amt;
      positions.push(holding(product.toUpperCase(), quantity));
    }
  }
  return positions;
}

const dualInvestmentOrder = z.object({
  ordId: z.string(),
  notionalSz: decimalString,
  notionalCcy: z.string(),
});

/** 双币赢，只算本金。按订单经历的先后查询各个状态，查询途中换了状态的订单也不会漏掉。 */
async function dualInvestment(okx: Okx) {
  const orders = new Map<string, ProviderPosition>();
  for (const state of ["live", "pending_settle", "pending_redeem"]) {
    const pages = okx.pages(
      "/api/v5/finance/sfp/dcd/order-history",
      dualInvestmentOrder,
      { state },
      ({ ordId }) => ordId,
      ({ ordId }) => ({ endId: ordId }),
      1_000,
    );
    for await (const page of pages) {
      for (const { ordId, notionalCcy, notionalSz } of page) {
        orders.set(ordId, holding(notionalCcy, notionalSz));
      }
    }
  }
  return [...orders.values()];
}

const loan = z.object({ collateralData: z.array(amount), loanData: z.array(amount) });

/** 活期借币。质押物已经从资金账户划走，借到的币在资金账户里，所以两边都要算。 */
async function flexibleLoan(okx: Okx) {
  const loans = await okx.list("/api/v5/finance/flexible-loan/loan-info", loan);
  return loans.flatMap(({ collateralData, loanData }) => [
    ...collateralData.map(({ ccy, amt }) => holding(ccy, amt)),
    ...loanData.map(({ ccy, amt }) => holding(ccy, amt.neg())),
  ]);
}

const keyConfig = z.object({ perm: z.string(), uid: z.string().optional() });
const PERMISSIONS: Record<string, string> = { trade: "交易", withdraw: "提币" };

async function readKey(okx: Okx) {
  const { perm, uid } = await okx.single("/api/v5/account/config", keyConfig);
  const warnings = warnPermissions(perm.split(",").flatMap((name) => PERMISSIONS[name] ?? []));
  return { uid, warnings };
}

const valuation = z.object({ totalBal: decimalString });

const bill = z.object({
  billId: z.string(),
  type: z.string(),
  ccy: z.string(),
  balChg: decimalString,
  ts: time,
});
type Bill = z.infer<typeof bill>;

const codes = (...groups: string[]) => new Set(groups.flatMap((group) => group.split(" ")));

/**
 * 资金账单里和外部的往来。balChg 带正负号，成对的账单都要计入：
 * 提现和撤销、C2C 卖出和取消，相加后正好是真正转走的数量。
 */
const EXTERNAL = codes(
  "1 2 13 221 222", // 充值、提现、撤销提现、提现手续费和退款
  "116 117 118 132 133 134", // C2C 和法币订单：卖出、买入、取消，以及客服冻结、解冻、转交
  "200", // 买币
  "20 21 22 23 361", // 主账户和子账户之间的划转
  "72 73 74 313 314 315", // 用户之间送币、送礼物
  "476 477", // 云交易所
);
/** 资金账户和自己的交易账户之间的划转。 */
const OWN_TRADING = codes("130 131 311");
/** 收益、费用和产品的本金进出，不是出入金。 */
const INTERNAL = codes(
  "28 48 68 83 89 139 146 150 151 152 172 173 185 189 223 229 232 233 263 265 266 271 299 300", // 奖励、返佣和分润
  "328 333 350 354 400 408 516 523", // 利息和体验金收益
  "84 181 220 346 347", // 违约金、偿还空投、下架和机构借贷的利息
  "75 76 77 78 80 82 124 137 138 174 329 330 331 332 348 349 509 511 518", // 活期赚币、质押和 Jumpstart
  "304 305 306 307 308 309 339 340 341 342 343 344", // 定期赚币
  "160 161 162 163 202 203 204 205 207 208 209 210 225 226 227 228 240 241 242 243 249 250 251 252", // 双币赢等结构化产品
  "135 272 273", // 跨链兑换和闪兑
  "175 176 177 178 179 180 212 215 217 218", // 借币
  "195 196 197 198 199", // 不可交易资产，不在持仓里
);

/** 按最短的月份算。 */
const MONTH = 28 * 24 * 3_600_000;
/** 同一笔划转在两个账户里的账单相差不到 1 秒，这里留足余量。 */
const PAIR_WINDOW = 60_000;

/** 读取 from 之后的账单，从新到旧。 */
async function billsSince(
  okx: Okx,
  path: string,
  query: Query,
  before: (last: Bill) => Query,
  from: number,
  interval?: number,
) {
  const bills: Bill[] = [];
  const pages = okx.pages(path, bill, query, ({ billId }) => billId, before, interval);
  for await (const page of pages) {
    bills.push(...page.filter(({ ts }) => ts >= from));
    if (page.some(({ ts }) => ts < from)) break;
  }
  return bills;
}

/** asset/bills 只有最近一个月。更早的在 bills-history，限流更严，而且晚 30 秒左右。 */
function fundingBills(okx: Okx, from: number, now: Date) {
  const recent = from >= now.getTime() - MONTH;
  return billsSince(
    okx,
    recent ? "/api/v5/asset/bills" : "/api/v5/asset/bills-history",
    {},
    ({ ts }) => ({ after: `${ts + 1}` }),
    from,
    recent ? undefined : 1_000,
  );
}

/** 交易账户的划转。11 是转入，12 是转出。 */
async function tradingTransfers(okx: Okx, from: number) {
  const bills = ["11", "12"].map((subType) =>
    billsSince(
      okx,
      "/api/v5/account/bills-archive",
      { type: "1", subType },
      ({ billId }) => ({ after: billId }),
      from,
    ),
  );
  return (await Promise.all(bills)).flat();
}

/**
 * 去掉和自己资金账户之间的划转，它们在资金账单里有金额相反的一条。
 * 剩下的对方是别的账户，例如主账户直接转进子账户的交易账户。
 */
function withoutOwnTransfers(transfers: Bill[], funding: Bill[]) {
  const own = funding.filter(({ type }) => OWN_TRADING.has(type));
  return transfers.filter(({ ccy, balChg, ts }) => {
    const match = own.findIndex(
      (other) =>
        other.ccy === ccy &&
        other.balChg.plus(balChg).isZero() &&
        Math.abs(other.ts - ts) <= PAIR_WINDOW,
    );
    if (match >= 0) own.splice(match, 1);
    return match < 0;
  });
}

/** 不认识或文档没写清楚的账单类型，可能是出入金，提醒用户。金额为零的不影响余额。 */
async function billWarnings(okx: Okx, now: Date) {
  const counts = new Map<string, number>();
  for (const { type, balChg } of await fundingBills(okx, now.getTime() - MONTH, now)) {
    const known = EXTERNAL.has(type) || OWN_TRADING.has(type) || INTERNAL.has(type);
    if (!known && !balChg.isZero()) counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  return [...counts].map(
    ([type, count]) =>
      `最近 28 天有 ${count} 笔类型为 ${type} 的资金账单，不确定是不是出入金，没有计入。`,
  );
}

export const okx: PositionProvider<Credentials> = {
  id: "okx",
  name: "OKX",
  auth: {
    type: "fields",
    schema: credentials,
    fields: [
      { name: "apiKey", label: "API key" },
      { name: "secretKey", label: "Secret key", secret: true },
      { name: "passphrase", label: "Passphrase", secret: true },
    ],
  },
  help: "新建 API key 时只勾选“读取”权限。OKX 子账户要用它自己的 key 单独添加。",
  schedule: { every: 60, minInterval: 1 },

  async fetchPositions(ctx) {
    const client = connect(ctx);
    const [key, ofBills, { totalBal }, ...positions] = await Promise.all([
      readKey(client),
      billWarnings(client, ctx.now),
      client.single("/api/v5/asset/asset-valuation", valuation, { ccy: "USD" }),
      tradingAccount(client),
      fundingAccount(client),
      simpleEarn(client),
      onChainEarn(client),
      stakingInTransit(client, "eth"),
      stakingInTransit(client, "sol"),
      dualInvestment(client),
      flexibleLoan(client),
    ]);
    return {
      accountIds: key.uid ? [key.uid] : [],
      positions: positions.flat(),
      reportedTotal: { amount: totalBal, currency: "USD" },
      warnings: [...key.warnings, ...ofBills],
    };
  },

  async fetchCashFlows(ctx, { from, to }) {
    const client = connect(ctx);
    const [funding, transfers] = await Promise.all([
      fundingBills(client, from.getTime() - PAIR_WINDOW, ctx.now),
      tradingTransfers(client, from.getTime()),
    ]);
    // 刚发生的划转，资金账户那边的账单可能还没出来。留到下次更新再判断，因为记错了不会撤销。
    const settled = transfers.filter(({ ts }) => ts <= to.getTime() - PAIR_WINDOW);
    const flow = (account: string, { billId, ts, ccy, balChg }: Bill): ProviderCashFlow => ({
      externalId: `${account}:${billId}`,
      occurredAt: new Date(ts),
      instrument: instrumentOf(ccy),
      amount: balChg,
    });
    return [
      ...funding.filter(({ type }) => EXTERNAL.has(type)).map((item) => flow("funding", item)),
      ...withoutOwnTransfers(settled, funding).map((item) => flow("trading", item)),
    ].filter(
      ({ occurredAt, amount: change }) =>
        occurredAt >= from && occurredAt <= to && !change.isZero(),
    );
  },
};
