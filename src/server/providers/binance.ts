import { createHmac } from "node:crypto";
import { z } from "zod";
import { Decimal, decimalString } from "../decimal";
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
import type {
  Context,
  DateRange,
  PositionProvider,
  ProviderCashFlow,
  ProviderPosition,
} from "./types";

const ORIGIN = "https://api.binance.com";
const USDT_FUTURES = "https://fapi.binance.com";
const COIN_FUTURES = "https://dapi.binance.com";
const PORTFOLIO_MARGIN = "https://papi.binance.com";
const DAY = 24 * 3_600_000;

const text = z.string().trim().min(1);
const credentials = z.object({ apiKey: text, secretKey: text });
type Credentials = z.infer<typeof credentials>;

const time = z.string().regex(/^\d+$/).transform(Number);
const errorBody = z.object({
  code: z.string(),
  msg: z.string().nullish(),
  message: z.string().nullish(),
});

export const binanceExchange: Exchange<Credentials> = {
  name: "币安",
  // 每个接口每分钟 12000 权重，默认间隔够权重 20 以内的接口用。
  interval: 100,
  sign(url, now, { apiKey, secretKey }) {
    url.searchParams.set("timestamp", String(now.getTime()));
    const signature = createHmac("sha256", secretKey).update(url.search.slice(1)).digest("hex");
    url.searchParams.set("signature", signature);
    return { "X-MBX-APIKEY": apiKey };
  },
  async serverTime(ctx) {
    const { body } = await requestJson(ctx, `${ORIGIN}/api/v3/time`);
    return parseResponse(z.object({ serverTime: time }), body, "币安时间").serverTime;
  },
  readError(body) {
    const { data } = errorBody.safeParse(body);
    // C2C、法币和 Pay 的接口成功时也带 code。
    if (!data || data.code === "000000") return undefined;
    return { code: data.code, message: data.msg ?? data.message ?? "" };
  },
  rejections: {
    "-1003": "rate",
    "-1021": "clock",
    "-1022": "key",
    "-2008": "key",
    "-2014": "key",
    "-2015": "access",
    "-12014": "rate",
  },
};

type Query = Record<string, string | number>;

function connect(ctx: Context<Credentials>) {
  const send = createClient(binanceExchange, ctx);

  async function read<T>(
    url: string,
    schema: z.ZodType<T>,
    query: Query = {},
    { interval, method }: { interval?: number; method?: "GET" | "POST" } = {},
  ) {
    const target = new URL(url, ORIGIN);
    for (const [name, value] of Object.entries(query)) target.searchParams.set(name, `${value}`);
    const body = await send(target, interval, method);
    return parseResponse(schema, body, `币安接口 ${target.pathname} `);
  }

  return {
    read,
    /** 按页码读取全部记录。各接口的分页参数名不同，由 pageOf 给出。 */
    async readAll<T>(
      path: string,
      schema: z.ZodType<T[]>,
      idOf: (item: T) => string,
      { size, pageOf, query, interval }: Paging,
    ) {
      const items: T[] = [];
      let index = 0;
      const load = () => read(path, schema, { ...query, ...pageOf(index++, size) }, { interval });
      for await (const page of readPages(size, idOf, load)) items.push(...page);
      return items;
    },
  };
}

interface Paging {
  /** 文档写明的每页上限。 */
  size: number;
  pageOf: (index: number, size: number) => Query;
  query?: Query;
  interval?: number;
}

type Binance = ReturnType<typeof connect>;

const byCurrent = (index: number, size: number): Query => ({ current: index + 1, size });
const rowsOf = <T>(item: z.ZodType<T>) =>
  z.object({ rows: z.array(item) }).transform(({ rows }) => rows);

/** 把平台明确表示“没有开通”的错误码当作没有数据，其他错误照常抛出。 */
async function emptyWhen<T>(codes: string[], load: Promise<T[]>): Promise<T[]> {
  try {
    return await load;
  } catch (error) {
    if (error instanceof ExchangeError && codes.includes(error.code)) return [];
    throw error;
  }
}

/** 和原币 1:1 兑换的资产。WBETH 和 BNSOL 的兑换比例会变，有自己的行情，不在这里。 */
const WRAPPED: Record<string, string> = { BETH: "ETH", BFUSD: "USDT", RWUSD: "USDC" };
/** LD 开头的是活期理财凭证，例如 LDUSDT。LDO 是另一种代币。 */
const receiptOf = (asset: string) => /^LD(?!O$)(.+)$/.exec(asset)?.[1];

function instrumentOf(asset: string) {
  const base = receiptOf(asset) ?? asset;
  return currencyRef(WRAPPED[base] ?? base);
}

type Balance = { asset: string; amount: Decimal };
const holding = ({ asset, amount }: Balance): ProviderPosition => ({
  instrument: instrumentOf(asset),
  quantity: amount,
});

const walletAssets = z.array(
  z
    .object({
      asset: z.string(),
      free: decimalString,
      locked: decimalString,
      freeze: decimalString,
      withdrawing: decimalString,
    })
    // 提现完成时才从 withdrawing 扣除，出入金也在那时记录。
    .transform(({ asset, free, locked, freeze, withdrawing }): Balance => ({
      asset,
      amount: Decimal.sum(free, locked, freeze, withdrawing),
    })),
);

const spotAccount = (api: Binance) =>
  api.read("/sapi/v3/asset/getUserAsset", walletAssets, {}, { method: "POST" });
const fundingAccount = (api: Binance) =>
  api.read("/sapi/v1/asset/get-funding-asset", walletAssets, {}, { method: "POST" });

/** 理财接口每次 150 权重，每分钟最多 80 次。 */
const EARN_INTERVAL = 750;

const flexiblePosition = z.object({
  asset: z.string(),
  productId: z.string(),
  totalAmount: decimalString,
  collateralAmount: decimalString,
});

async function flexibleEarn(api: Binance) {
  const rows = await api.readAll(
    "/sapi/v1/simple-earn/flexible/position",
    rowsOf(flexiblePosition),
    ({ productId }) => productId,
    { size: 100, pageOf: byCurrent, interval: EARN_INTERVAL },
  );
  // 活期借币的质押物锁在理财账户里。按字段名，总额应该包含质押部分；质押更多时说明没有包含。
  return rows.map(({ asset, totalAmount, collateralAmount }): Balance => ({
    asset,
    amount: totalAmount.gte(collateralAmount) ? totalAmount : totalAmount.plus(collateralAmount),
  }));
}

const lockedPosition = z.object({
  positionId: z.string(),
  asset: z.string(),
  amount: decimalString,
  redeemingAmt: decimalString,
  status: z.string(),
});

async function lockedEarn(api: Binance, product: "simple-earn" | "onchain-yields") {
  const rows = await api.readAll(
    `/sapi/v1/${product}/locked/position`,
    rowsOf(lockedPosition),
    ({ positionId }) => positionId,
    { size: 100, pageOf: byCurrent, interval: EARN_INTERVAL },
  );
  // 部分赎回时，途中的数量不在 amount 里。全部赎回时两个字段是同一笔钱。
  return rows.map(({ asset, amount, redeemingAmt, status }): Balance => ({
    asset,
    amount: status === "REDEEMING" ? Decimal.max(amount, redeemingAmt) : amount.plus(redeemingAmt),
  }));
}

const redemption = z.union([
  z
    .object({
      time,
      status: z.string(),
      distributeAsset: z.string(),
      distributeAmount: decimalString,
    })
    .transform(({ distributeAsset, distributeAmount, ...rest }) => ({
      ...rest,
      asset: distributeAsset,
      amount: distributeAmount,
    })),
  z
    .object({ time, status: z.string(), receiveAsset: z.string(), receiveAmount: decimalString })
    .transform(({ receiveAsset, receiveAmount, ...rest }) => ({
      ...rest,
      asset: receiveAsset,
      amount: receiveAmount,
    })),
]);

/** WBETH、BNSOL、BFUSD 和 RWUSD 平时在现货账户里。赎回要等几天，这期间哪个余额里都没有。 */
async function redeeming(api: Binance, path: string, now: Date) {
  const rows = await api.readAll(
    path,
    rowsOf(redemption),
    ({ time, asset, amount }) => `${time}:${asset}:${amount.toString()}`,
    {
      size: 100,
      pageOf: byCurrent,
      // 时间跨度上限是 3 个月。不填只返回最近 30 天，而 ETH 排队退出可能更久。
      query: { startTime: now.getTime() - 89 * DAY, endTime: now.getTime() },
      interval: EARN_INTERVAL,
    },
  );
  return rows.filter(({ status }) => status === "PENDING");
}

const dualPosition = z.object({
  id: z.string(),
  investCoin: z.string(),
  subscriptionAmount: decimalString,
});

/** 双币投资，只算本金。按订单经历的先后查询，途中换了状态的订单不会漏掉，也不会重复。 */
async function dualInvestment(api: Binance) {
  const orders = new Map<string, Balance>();
  for (const status of ["PENDING", "PURCHASE_SUCCESS", "SETTLING", "REFUNDING"]) {
    const rows = await api.readAll(
      "/sapi/v1/dci/product/positions",
      z.object({ list: z.array(dualPosition) }).transform(({ list }) => list),
      ({ id }) => id,
      {
        size: 100,
        pageOf: (index, pageSize) => ({ pageIndex: index + 1, pageSize }),
        query: { status },
      },
    );
    for (const { id, investCoin, subscriptionAmount } of rows) {
      orders.set(id, { asset: investCoin, amount: subscriptionAmount });
    }
  }
  return [...orders.values()];
}

const loanOrder = z.object({
  loanCoin: z.string(),
  collateralCoin: z.string(),
  totalDebt: decimalString,
});

/** 活期借币，只减去负债。借到的币在现货账户里，质押物在活期理财里。 */
async function flexibleLoan(api: Binance) {
  const orders = await api.readAll(
    "/sapi/v2/loan/flexible/ongoing/orders",
    rowsOf(loanOrder),
    ({ loanCoin, collateralCoin }) => `${loanCoin}:${collateralCoin}`,
    {
      size: 100,
      pageOf: (index, limit) => ({ current: index + 1, limit }),
      interval: 1_500,
    },
  );
  return orders.map(({ loanCoin, totalDebt }): Balance => ({
    asset: loanCoin,
    amount: totalDebt.neg(),
  }));
}

/** netAsset 已经减去借款和利息。 */
const marginAsset = z
  .object({ asset: z.string(), netAsset: decimalString })
  .transform(({ asset, netAsset }): Balance => ({ asset, amount: netAsset }));

async function crossMargin(api: Binance) {
  const schema = z.object({ userAssets: z.array(marginAsset) });
  return (await api.read("/sapi/v1/margin/account", schema)).userAssets;
}

async function isolatedMargin(api: Binance) {
  const pair = z.object({ baseAsset: marginAsset, quoteAsset: marginAsset });
  const schema = z.object({ assets: z.array(pair) });
  const { assets } = await api.read("/sapi/v1/margin/isolated/account", schema);
  return assets.flatMap(({ baseAsset, quoteAsset }) => [baseAsset, quoteAsset]);
}

/** marginBalance 是钱包余额加未实现盈亏。 */
const futuresAssets = z.object({
  assets: z.array(
    z
      .object({ asset: z.string(), marginBalance: decimalString })
      .transform(({ asset, marginBalance }): Balance => ({ asset, amount: marginBalance })),
  ),
});

async function futures(api: Binance, url: string) {
  return (await api.read(url, futuresAssets)).assets;
}

/** 文档示例里，没有仓位时未实现盈亏是空字符串。 */
const amountOrEmpty = z
  .literal("")
  .transform(() => new Decimal(0))
  .or(decimalString);

/** totalWalletBalance 不含借款、利息和未实现盈亏，所以从各部分算出净值。 */
const unifiedBalances = z.array(
  z
    .object({
      asset: z.string(),
      crossMarginFree: amountOrEmpty,
      crossMarginLocked: amountOrEmpty,
      crossMarginBorrowed: amountOrEmpty,
      crossMarginInterest: amountOrEmpty,
      umWalletBalance: amountOrEmpty,
      umUnrealizedPNL: amountOrEmpty,
      cmWalletBalance: amountOrEmpty,
      cmUnrealizedPNL: amountOrEmpty,
    })
    .transform((row): Balance => ({
      asset: row.asset,
      amount: Decimal.sum(
        row.crossMarginFree,
        row.crossMarginLocked,
        row.crossMarginBorrowed.neg(),
        row.crossMarginInterest.neg(),
        row.umWalletBalance,
        row.umUnrealizedPNL,
        row.cmWalletBalance,
        row.cmUnrealizedPNL,
      ),
    })),
);

const accountInfo = z.object({
  isMarginEnabled: z.boolean(),
  isFutureEnabled: z.boolean(),
  isPortfolioMarginRetailEnabled: z.boolean(),
});

/**
 * 杠杆和合约。没有开通的产品查了会报错，所以先看账户开通了什么。
 * 开通统一账户后，全仓杠杆和两种合约的钱包合并成一个，再单独查就会重复。逐仓不参与合并。
 */
async function tradingAccounts(api: Binance) {
  const account = await api.read("/sapi/v1/account/info", accountInfo);
  const unified = account.isPortfolioMarginRetailEnabled;
  const balances = await Promise.all([
    unified ? api.read(`${PORTFOLIO_MARGIN}/papi/v1/balance`, unifiedBalances) : [],
    account.isMarginEnabled && !unified ? emptyWhen(["-3003"], crossMargin(api)) : [],
    account.isMarginEnabled ? isolatedMargin(api) : [],
    account.isFutureEnabled && !unified ? futures(api, `${USDT_FUTURES}/fapi/v3/account`) : [],
    account.isFutureEnabled && !unified ? futures(api, `${COIN_FUTURES}/dapi/v1/account`) : [],
  ]);
  return balances.flat();
}

const walletBalances = z.array(z.object({ walletName: z.string(), balance: decimalString }));
/** 没有明细接口的钱包，用平台给出的估值代替持仓。否则钱转进去就会被当成亏损。 */
const VALUED_WALLETS = new Set(["Options", "Trading Bots", "Copy Trading"]);

const keyPermissions = z.object({
  enableWithdrawals: z.boolean(),
  enableSpotAndMarginTrading: z.boolean(),
  enableFutures: z.boolean(),
  enableMargin: z.boolean().optional(),
  enableVanillaOptions: z.boolean().optional(),
  enablePortfolioMarginTrading: z.boolean().optional(),
});

/** 主账户和子账户各有自己的 UID，换 key 也不变。 */
const accountUid = z.object({ uid: z.string().min(1) });

async function keyWarnings(api: Binance) {
  const key = await api.read("/sapi/v1/account/apiRestrictions", keyPermissions);
  const canTrade =
    key.enableSpotAndMarginTrading ||
    key.enableFutures ||
    key.enableMargin ||
    key.enableVanillaOptions ||
    key.enablePortfolioMarginTrading;
  return warnPermissions([
    ...(canTrade ? ["交易"] : []),
    ...(key.enableWithdrawals ? ["提币"] : []),
  ]);
}

interface Span {
  /** 一次查询最多跨多少天。 */
  days: number;
  /** 平台只保留最近多少天的记录。 */
  kept?: number;
  /** 接口按创建时间筛选，而到账更晚，所以多往前查几天。 */
  earlier?: number;
}

/** 按接口允许的跨度切分时间，逐段读取。 */
async function readSpans<T>(
  { from, to }: DateRange,
  { days, kept = Infinity, earlier = 0 }: Span,
  load: (start: number, end: number) => Promise<T[]>,
) {
  const items: T[] = [];
  const last = to.getTime();
  let start = Math.max(from.getTime() - earlier * DAY, last - kept * DAY);
  for (; start <= last; start += days * DAY) {
    items.push(...(await load(start, Math.min(start + days * DAY - 1, last))));
  }
  return items;
}

/** 没有页码的接口。一页装不下就把时间对半分，不依赖返回顺序。 */
async function readDense<T>(
  size: number,
  start: number,
  end: number,
  load: (start: number, end: number) => Promise<T[]>,
): Promise<T[]> {
  const page = await load(start, end);
  if (page.length < size) return page;
  if (start >= end) throw new TemporaryError("币安同一时刻的记录太多，无法取全。");
  const middle = Math.floor((start + end) / 2);
  return [
    ...(await readDense(size, start, middle, load)),
    ...(await readDense(size, middle + 1, end, load)),
  ];
}

function flow(externalId: string, at: number, asset: string, amount: Decimal): ProviderCashFlow {
  return { externalId, occurredAt: new Date(at), instrument: instrumentOf(asset), amount };
}

const byOffset = (index: number, limit: number): Query => ({ offset: index * limit, limit });

const deposit = z.object({
  id: z.string(),
  coin: z.string(),
  amount: decimalString,
  status: z.string(),
  insertTime: time,
  completeTime: time.nullish(),
});
/** 1 是成功，6 是已入账但还不能提现。两种状态下余额都已经增加。 */
const CREDITED = new Set(["1", "6"]);

async function deposits(api: Binance, range: DateRange) {
  const rows = await readSpans(range, { days: 90, earlier: 14 }, (startTime, endTime) =>
    api.readAll("/sapi/v1/capital/deposit/hisrec", z.array(deposit), ({ id }) => id, {
      size: 1_000,
      pageOf: byOffset,
      query: { startTime, endTime },
    }),
  );
  return rows
    .filter(({ status }) => CREDITED.has(status))
    .map(({ id, coin, amount, insertTime, completeTime }) =>
      flow(`deposit:${id}`, completeTime || insertTime, coin, amount),
    );
}

const utcTime = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  .transform((value) => Date.parse(`${value.replace(" ", "T")}Z`));
const withdrawal = z.object({
  id: z.string(),
  coin: z.string(),
  amount: decimalString,
  transactionFee: decimalString,
  status: z.string(),
  applyTime: utcTime,
  completeTime: utcTime.or(z.literal("")).nullish(),
});

/** 完成之前钱还在 withdrawing 里，也可能取消，所以只算状态 6。 */
async function withdrawals(api: Binance, range: DateRange) {
  const rows = await readSpans(range, { days: 90, earlier: 14 }, (startTime, endTime) =>
    api.readAll("/sapi/v1/capital/withdraw/history", z.array(withdrawal), ({ id }) => id, {
      size: 1_000,
      pageOf: byOffset,
      query: { startTime, endTime },
    }),
  );
  return rows
    .filter(({ status }) => status === "6")
    .map(({ id, coin, amount, transactionFee, applyTime, completeTime }) =>
      // amount 是到账数量，不含手续费。
      flow(`withdrawal:${id}`, completeTime || applyTime, coin, amount.plus(transactionFee).neg()),
    );
}

/** 法币接口没有记录时只返回 total 为 0，不带 data。其他情况缺少 data 仍然算格式不对。 */
const dataOf = <T>(item: z.ZodType<T>) =>
  z
    .object({ data: z.array(item).nullish(), total: z.string().optional() })
    .refine(({ data, total }) => data || total === "0", { path: ["data"] })
    .transform(({ data }) => data ?? []);
const byRows = (index: number, rows: number): Query => ({ page: index + 1, rows });

const fiatOrder = z.object({
  orderNo: z.string(),
  fiatCurrency: z.string(),
  amount: decimalString,
  totalFee: decimalString,
  status: z.string(),
  updateTime: time,
});
const FIAT_DONE = new Set(["Successful", "Finished"]);

async function fiatOrders(api: Binance, range: DateRange) {
  // 文档没有写跨度上限，默认是 30 天。社区反馈跨度太长时会直接返回空列表。
  return readSpans(range, { days: 30, earlier: 14 }, async (beginTime, endTime) => {
    const read = async (transactionType: 0 | 1, interval: number) => {
      const orders = await api.readAll(
        "/sapi/v1/fiat/orders",
        dataOf(fiatOrder),
        ({ orderNo }) => orderNo,
        { size: 500, pageOf: byRows, query: { transactionType, beginTime, endTime }, interval },
      );
      return orders.filter(({ status }) => FIAT_DONE.has(status));
    };
    // 每次 45000 权重，每分钟最多 4 次。充值和提现连着查，下一段再等。
    const received = await read(0, 0);
    const sent = await read(1, 30_000);
    return [
      ...received.map(({ orderNo, updateTime, fiatCurrency, amount }) =>
        flow(`fiat-deposit:${orderNo}`, updateTime, fiatCurrency, amount),
      ),
      ...sent.map(({ orderNo, updateTime, fiatCurrency, amount, totalFee }) =>
        flow(`fiat-withdrawal:${orderNo}`, updateTime, fiatCurrency, amount.plus(totalFee).neg()),
      ),
    ];
  });
}

const fiatPurchase = z.object({
  orderNo: z.string(),
  cryptoCurrency: z.string(),
  obtainAmount: decimalString,
  paymentMethod: z.string().nullish(),
  status: z.string(),
  updateTime: time,
});

/**
 * 用银行卡或转账直接买币。用账户里的法币余额买不算，那笔法币充值时已经记过。
 * 卖币记录不返回收款方式，分不清是留在账户里还是到了银行卡，所以不查。
 */
async function fiatPurchases(api: Binance, range: DateRange) {
  const orders = await readSpans(range, { days: 30, earlier: 14 }, (beginTime, endTime) =>
    api.readAll("/sapi/v1/fiat/payments", dataOf(fiatPurchase), ({ orderNo }) => orderNo, {
      size: 500,
      pageOf: byRows,
      query: { transactionType: 0, beginTime, endTime },
    }),
  );
  return orders
    .filter(
      ({ status, paymentMethod }) => status === "Completed" && paymentMethod !== "Cash Balance",
    )
    .map(({ orderNo, updateTime, cryptoCurrency, obtainAmount }) =>
      flow(`fiat-purchase:${orderNo}`, updateTime, cryptoCurrency, obtainAmount),
    );
}

const peerOrder = z.object({
  orderNumber: z.string(),
  tradeType: z.enum(["BUY", "SELL"]),
  asset: z.string(),
  amount: decimalString,
  commission: decimalString.nullish(),
  takerCommission: decimalString.nullish(),
  advertisementRole: z.string().nullish(),
  orderStatus: z.string(),
  createTime: time,
});

/** C2C 买卖。没有完成时间，只能用下单时间。 */
async function peerTrades(api: Binance, range: DateRange) {
  const orders = await readSpans(
    range,
    { days: 30, kept: 180, earlier: 14 },
    async (startTimestamp, endTimestamp) => {
      const sides = ["BUY", "SELL"].map((tradeType) =>
        api.readAll(
          "/sapi/v1/c2c/orderMatch/listUserOrderHistory",
          dataOf(peerOrder),
          ({ orderNumber }) => orderNumber,
          { size: 100, pageOf: byRows, query: { tradeType, startTimestamp, endTimestamp } },
        ),
      );
      return (await Promise.all(sides)).flat();
    },
  );
  return orders
    .filter(({ orderStatus }) => orderStatus === "COMPLETED")
    .map(({ orderNumber, createTime, asset, amount, tradeType, ...order }) => {
      // commission 是挂单方的手续费，takerCommission 是吃单方的。
      const isTaker = order.advertisementRole === "TAKER";
      const fee = (isTaker ? order.takerCommission : order.commission) ?? new Decimal(0);
      const change = tradeType === "BUY" ? amount.minus(fee) : amount.plus(fee).neg();
      return flow(`c2c:${orderNumber}`, createTime, asset, change);
    });
}

const payment = z.object({
  orderType: z.string(),
  transactionId: z.string(),
  transactionTime: time,
  amount: decimalString,
  fundsDetail: z.array(
    z.object({
      currency: z.string(),
      amount: decimalString,
      walletAssetCost: z.record(z.string(), decimalString).nullish(),
    }),
  ),
});
/** 用银行卡付的部分，没有动用账户余额。 */
const CARD_WALLETS = ["4", "6"];

/** 和其他用户的转账，以及 Pay 付款和收款。amount 收入为正，支出为负。 */
async function payments(api: Binance, range: DateRange) {
  const limit = 100;
  const rows = await readSpans(range, { days: 90, kept: 540 }, (start, end) =>
    readDense(limit, start, end, (startTime, endTime) =>
      api.read(
        "/sapi/v1/pay/transactions",
        dataOf(payment),
        { startTime, endTime, limit },
        { interval: 1_000 },
      ),
    ),
  );
  return rows.flatMap(({ orderType, transactionId, transactionTime, amount, fundsDetail }) =>
    // 支付的币种可以和标价的不同，余额按 fundsDetail 变动。
    fundsDetail.map((funds) => {
      const byCard = CARD_WALLETS.map((id) => funds.walletAssetCost?.[id] ?? new Decimal(0));
      const moved = funds.amount.abs().minus(Decimal.sum(...byCard));
      return flow(
        `pay:${orderType}:${transactionId}:${funds.currency}`,
        transactionTime,
        funds.currency,
        amount.isNegative() ? moved.neg() : moved,
      );
    }),
  );
}

/** 不是主账户，或者没有子账户关系。-1002 不在这几个接口的说明里，来自开发者社区。 */
const NO_SUB_ACCOUNTS = ["-1002", "-4006", "-5012", "-5021"];

const transfer = z.object({
  tranId: z.string(),
  asset: z.string(),
  status: z.string(),
});
/** 两个接口的记录有重叠，用 tranId 去重。 */
const TRANSFER_HISTORIES = [
  {
    path: "/sapi/v1/sub-account/universalTransfer",
    schema: z
      .object({
        result: z.array(
          transfer
            .extend({
              fromEmail: z.string(),
              toEmail: z.string(),
              amount: decimalString,
              createTimeStamp: time,
            })
            .transform(({ fromEmail, toEmail, createTimeStamp, ...rest }) => ({
              ...rest,
              from: fromEmail,
              to: toEmail,
              at: createTimeStamp,
            })),
        ),
      })
      .transform(({ result }) => result),
  },
  {
    path: "/sapi/v1/sub-account/sub/transfer/history",
    schema: z.array(
      transfer
        .extend({ from: z.string(), to: z.string(), qty: decimalString, time })
        .transform(({ qty, time: at, ...rest }) => ({ ...rest, amount: qty, at })),
    ),
  },
];

/** 主账户和子账户之间的划转。子账户之间的、账户内部的都不算。 */
async function masterTransfers(api: Binance, range: DateRange, subAccounts: Set<string>) {
  const rows = await readSpans(range, { days: 7 }, async (startTime, endTime) => {
    // 只能按转出方查询，不填表示主账户转出。
    const queries = [undefined, ...subAccounts].flatMap((fromEmail) =>
      TRANSFER_HISTORIES.map(({ path, schema }) =>
        api.readAll(path, schema, ({ tranId }) => tranId, {
          size: 500,
          pageOf: (index, limit) => ({ page: index + 1, limit }),
          query: { ...(fromEmail && { fromEmail }), startTime, endTime },
        }),
      ),
    );
    return (await Promise.all(queries)).flat();
  });
  return rows.flatMap(({ tranId, asset, amount, at, from, to, status }) => {
    const isOut = subAccounts.has(to);
    if (status !== "SUCCESS" || isOut === subAccounts.has(from)) return [];
    return [flow(`transfer:${tranId}`, at, asset, isOut ? amount.neg() : amount)];
  });
}

const ownTransfer = transfer.extend({ qty: decimalString, time });

/** 子账户自己的 key 能查到的划转。type 1 是转入，2 是转出。 */
async function subAccountTransfers(api: Binance, range: DateRange) {
  const limit = 500;
  const read = async (type: 1 | 2) => {
    const rows = await readSpans(range, { days: 30 }, (start, end) =>
      readDense(limit, start, end, (startTime, endTime) =>
        api.read("/sapi/v1/sub-account/transfer/subUserHistory", z.array(ownTransfer), {
          type,
          startTime,
          endTime,
          limit,
        }),
      ),
    );
    return rows.filter(({ status }) => status === "SUCCESS");
  };
  const [received, sent] = await Promise.all([read(1), read(2)]);
  return [
    ...received.map(({ tranId, time: at, asset, qty }) =>
      flow(`transfer-in:${tranId}`, at, asset, qty),
    ),
    ...sent.map(({ tranId, time: at, asset, qty }) =>
      flow(`transfer-out:${tranId}`, at, asset, qty.neg()),
    ),
  ];
}

const subAccountList = z
  .object({ subAccounts: z.array(z.object({ email: z.string() })) })
  .transform(({ subAccounts }) => subAccounts.map(({ email }) => email));

/** 只有主账户能列出子账户。不是主账户时返回 undefined。 */
async function subAccountEmails(api: Binance) {
  try {
    return await api.readAll("/sapi/v1/sub-account/list", subAccountList, (email) => email, {
      size: 200,
      pageOf: (index, limit) => ({ page: index + 1, limit }),
    });
  } catch (error) {
    if (error instanceof ExchangeError && NO_SUB_ACCOUNTS.includes(error.code)) return undefined;
    throw error;
  }
}

async function transfers(api: Binance, range: DateRange) {
  const emails = await subAccountEmails(api);
  if (!emails) return emptyWhen(NO_SUB_ACCOUNTS, subAccountTransfers(api, range));
  return emails.length > 0 ? masterTransfers(api, range, new Set(emails)) : [];
}

/** 文档写明“只支持主账户”。子账户不能使用法币、C2C 和 Pay。 */
const MAIN_ACCOUNT_ONLY = ["-4006"];

export const binance: PositionProvider<Credentials> = {
  id: "binance",
  name: "币安",
  auth: {
    type: "fields",
    schema: credentials,
    fields: [
      { name: "apiKey", label: "API key" },
      { name: "secretKey", label: "Secret key", secret: true },
    ],
  },
  help: "新建 API key 时选“系统生成”，只保留“允许读取”权限。开通合约或统一账户之前创建的 key 读不到它们，需要重新创建。子账户要用它自己的 key 单独添加。交易机器人、跟单和期权按平台估值计入。不包括 VIP 借币，以及没有查询接口的理财产品。卖币到银行卡、礼品卡和币安卡消费不会记为出入金。",
  // 法币记录接口的限流最严，一分钟内更新两次就会用完。
  schedule: { every: 60, minInterval: 2 },

  async fetchPositions(ctx) {
    const api = connect(ctx);
    const [{ uid }, warnings, wallets, spot, flexible, ...others] = await Promise.all([
      api.read("/api/v3/account", accountUid, { omitZeroBalances: "true" }),
      keyWarnings(api),
      api.read("/sapi/v1/asset/wallet/balance", walletBalances, { quoteAsset: "USDT" }),
      spotAccount(api),
      flexibleEarn(api),
      fundingAccount(api),
      lockedEarn(api, "simple-earn"),
      lockedEarn(api, "onchain-yields"),
      redeeming(api, "/sapi/v1/eth-staking/eth/history/redemptionHistory", ctx.now),
      redeeming(api, "/sapi/v1/sol-staking/sol/history/redemptionHistory", ctx.now),
      redeeming(api, "/sapi/v1/bfusd/history/redemptionHistory", ctx.now),
      redeeming(api, "/sapi/v1/rwusd/history/redemptionHistory", ctx.now),
      dualInvestment(api),
      flexibleLoan(api),
      tradingAccounts(api),
    ]);
    // 活期理财的凭证和理财持仓是同一笔钱。
    const earning = new Set(flexible.map(({ asset }) => asset));
    const balances = [
      ...spot.filter(({ asset }) => !earning.has(receiptOf(asset) ?? "")),
      ...flexible,
      ...others.flat(),
      ...wallets
        .filter(({ walletName }) => VALUED_WALLETS.has(walletName))
        .map(({ balance }) => ({ asset: "USDT", amount: balance })),
    ];
    return {
      accountIds: [uid],
      positions: balances.map(holding),
      reportedTotal: {
        amount: Decimal.sum(0, ...wallets.map(({ balance }) => balance)),
        currency: "USDT",
      },
      warnings,
    };
  },

  async fetchCashFlows(ctx, range) {
    const api = connect(ctx);
    const flows = await Promise.all([
      deposits(api, range),
      withdrawals(api, range),
      emptyWhen(MAIN_ACCOUNT_ONLY, fiatOrders(api, range)),
      emptyWhen(MAIN_ACCOUNT_ONLY, fiatPurchases(api, range)),
      emptyWhen(MAIN_ACCOUNT_ONLY, peerTrades(api, range)),
      emptyWhen(MAIN_ACCOUNT_ONLY, payments(api, range)),
      transfers(api, range),
    ]);
    const unique = new Map(flows.flat().map((item) => [item.externalId, item]));
    return [...unique.values()].filter(
      ({ occurredAt, amount }) =>
        occurredAt > range.from && occurredAt <= range.to && !amount.isZero(),
    );
  },
};
