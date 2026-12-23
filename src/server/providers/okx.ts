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

const keyConfig = z.object({ perm: z.string() });
const PERMISSIONS: Record<string, string> = { trade: "交易", withdraw: "提币" };

async function keyWarnings(okx: Okx) {
  const { perm } = await okx.single("/api/v5/account/config", keyConfig);
  return warnPermissions(perm.split(",").flatMap((name) => PERMISSIONS[name] ?? []));
}

const valuation = z.object({ totalBal: decimalString });

const deposit = z.object({
  depId: z.string(),
  ccy: z.string(),
  amt: decimalString,
  state: z.string(),
  ts: time,
});
/** 1 是已入账但还不能提现，2 是充值完成。两种状态下余额都已经增加。 */
const CREDITED = new Set(["1", "2"]);

const withdrawal = z.object({
  wdId: z.string(),
  ccy: z.string(),
  amt: decimalString,
  fee: decimalString,
  feeCcy: z.string(),
  state: z.string(),
  ts: time,
  nonTradableAsset: z.boolean(),
});
/** 其他状态都可能取消或失败，而已经保存的记录不会撤销，所以等到成功再算。 */
const SENT = "2";

/**
 * 读取 from 之后的记录，从新到旧。
 * 官方示例里 after 和 before 的方向与参数说明相反，所以只用 after 翻页，时间范围在本地判断。
 */
async function readSince<T extends { ts: number }>(
  okx: Okx,
  path: string,
  item: z.ZodType<T>,
  idOf: (item: T) => string,
  from: Date,
) {
  const records: T[] = [];
  const pages = okx.pages(path, item, {}, idOf, ({ ts }) => ({ after: `${ts + 1}` }));
  for await (const page of pages) {
    records.push(...page);
    if (page.some(({ ts }) => ts < from.getTime())) break;
  }
  return records;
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
  help: "新建 API key 时只勾选“读取”权限。OKX 子账户要用它自己的 key 单独添加。C2C 和法币通道的买卖不会记为出入金。",
  schedule: { every: 60, minInterval: 1 },

  async fetchPositions(ctx) {
    const client = connect(ctx);
    const [warnings, { totalBal }, ...positions] = await Promise.all([
      keyWarnings(client),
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
      positions: positions.flat(),
      reportedTotal: { amount: totalBal, currency: "USD" },
      warnings,
    };
  },

  async fetchCashFlows(ctx, { from, to }) {
    const client = connect(ctx);
    const [deposits, withdrawals] = await Promise.all([
      readSince(client, "/api/v5/asset/deposit-history", deposit, ({ depId }) => depId, from),
      readSince(client, "/api/v5/asset/withdrawal-history", withdrawal, ({ wdId }) => wdId, from),
    ]);
    const flow = (externalId: string, ts: number, ccy: string, change: Decimal) => ({
      externalId,
      occurredAt: new Date(ts),
      instrument: instrumentOf(ccy),
      amount: change,
    });
    const flows: ProviderCashFlow[] = [
      ...deposits
        .filter(({ state }) => CREDITED.has(state))
        .map(({ depId, ts, ccy, amt }) => flow(`deposit:${depId}`, ts, ccy, amt)),
      ...withdrawals
        // 不可交易资产没有估值，也不在持仓里。
        .filter(({ state, nonTradableAsset }) => state === SENT && !nonTradableAsset)
        .flatMap(({ wdId, ts, ccy, amt, fee, feeCcy }) => {
          // amt 不含手续费，余额减少的是两者之和。
          const id = `withdrawal:${wdId}`;
          if (feeCcy === ccy) return [flow(id, ts, ccy, amt.plus(fee).neg())];
          const sent = flow(id, ts, ccy, amt.neg());
          return fee.isZero() ? [sent] : [sent, flow(`${id}:fee`, ts, feeCcy, fee.neg())];
        }),
    ];
    return flows.filter(({ occurredAt }) => occurredAt >= from && occurredAt <= to);
  },
};
