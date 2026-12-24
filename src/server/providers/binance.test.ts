import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { Decimal } from "../decimal";
import { binance, binanceExchange } from "./binance";
import { CredentialsError, RateLimitedError } from "./errors";
import { createContext, describeProvider, replay, type Replies, summarize } from "./testing";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {}) }));
beforeEach(() => void vi.mocked(sleep).mockClear());

/** 官方签名示例里的密钥。 */
const credentials = {
  apiKey: "vmPUZE6mv9SD5VNHk4HlWFsOr6aKE2zvsw0MuIgwCIPy6utIco14y7Ju91duEh8A",
  secretKey: "NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j",
};
const DAY = 24 * 3_600_000;
const SAPI = "GET api.binance.com/sapi";
const PAPI = "GET papi.binance.com/papi/v1/balance";
const UM = "GET fapi.binance.com/fapi/v3/account";
const CM = "GET dapi.binance.com/dapi/v1/account";
const INFO = `${SAPI}/v1/account/info`;
const DUAL = `${SAPI}/v1/dci/product/positions`;

const wallet = (asset: string, free: string, extra: object = {}) => ({
  asset,
  free,
  locked: "0",
  freeze: "0",
  withdrawing: "0",
  btcValuation: "0",
  ...extra,
});
const margin = (asset: string, netAsset: string) => ({
  asset,
  borrowed: "9",
  free: "9",
  interest: "9",
  locked: "9",
  netAsset,
});
const redemption = (status: string, distributeAsset: string, distributeAmount: string) => ({
  time: 1575018510000,
  arrivalTime: 1575018510000,
  asset: "WBETH",
  amount: "21312.23223",
  distributeAsset,
  distributeAmount,
  status,
});
const dual = {
  id: "10160533",
  investCoin: "USDT",
  exercisedCoin: "BNB",
  subscriptionAmount: "0.5",
  settleDate: 1708416000000,
};

/** 字段取自官方文档的示例，补上了凭证代币、负债和途中的赎回。 */
const replies: Replies = {
  "GET api.binance.com/api/v3/account": { accountType: "SPOT", balances: [], uid: 354937868 },
  [INFO]: {
    vipLevel: 0,
    isMarginEnabled: true,
    isFutureEnabled: true,
    isOptionsEnabled: true,
    isPortfolioMarginRetailEnabled: false,
  },
  [`${SAPI}/v1/account/apiRestrictions`]: {
    ipRestrict: false,
    createTime: 1623840271000,
    enableReading: true,
    enableWithdrawals: false,
    enableInternalTransfer: true,
    enableMargin: false,
    enableFutures: false,
    permitsUniversalTransfer: true,
    enableVanillaOptions: false,
    enableSpotAndMarginTrading: false,
    enablePortfolioMarginTrading: false,
  },
  [`${SAPI}/v1/asset/wallet/balance`]: [
    { activate: true, balance: "300.25", walletName: "Spot" },
    { activate: true, balance: "0.71842752", walletName: "USDⓈ-M Futures" },
    { activate: true, balance: "1.5", walletName: "Options" },
    { activate: true, balance: "30.5", walletName: "Trading Bots" },
    { activate: true, balance: "7", walletName: "Copy Trading" },
  ],
  "POST api.binance.com/sapi/v3/asset/getUserAsset": [
    wallet("AVAX", "1"),
    wallet("USDT", "6.238383", { locked: "1", freeze: "2", withdrawing: "3" }),
    wallet("LDUSDT", "75.46"),
    wallet("LDBNB", "2"),
    wallet("LDO", "3"),
    wallet("BETH", "1.9"),
    wallet("WBETH", "1.1"),
    wallet("EUR", "20"),
  ],
  "POST api.binance.com/sapi/v1/asset/get-funding-asset": [wallet("USDT", "1")],
  [`${SAPI}/v1/simple-earn/flexible/position`]: {
    rows: [
      {
        totalAmount: "75.46000000",
        asset: "USDT",
        canRedeem: true,
        collateralAmount: "232.23123213",
        productId: "USDT001",
      },
      { totalAmount: "2", asset: "BTC", collateralAmount: "0.5", productId: "BTC001" },
    ],
    total: 2,
  },
  [`${SAPI}/v1/simple-earn/locked/position`]: {
    rows: [
      {
        positionId: 123123,
        asset: "AXS",
        amount: "122.09202928",
        redeemingAmt: "232.2323",
        status: "HOLDING",
      },
    ],
    total: 1,
  },
  [`${SAPI}/v1/onchain-yields/locked/position`]: {
    rows: [
      { positionId: "123123", asset: "BTC", amount: "1", redeemingAmt: "1", status: "REDEEMING" },
    ],
    total: 1,
  },
  [`${SAPI}/v1/eth-staking/eth/history/redemptionHistory`]: {
    rows: [redemption("SUCCESS", "ETH", "21338.0699"), redemption("PENDING", "ETH", "1.5")],
    total: 2,
  },
  [`${SAPI}/v1/sol-staking/sol/history/redemptionHistory`]: {
    rows: [redemption("PENDING", "SOL", "3"), redemption("FAILED", "SOL", "4")],
    total: 2,
  },
  [`${SAPI}/v1/bfusd/history/redemptionHistory`]: {
    rows: [
      {
        time: 1575018510000,
        asset: "BFUSD",
        amount: "51",
        receiveAsset: "USDT",
        receiveAmount: "50",
        fee: "1",
        status: "PENDING",
      },
    ],
    total: 1,
  },
  [`${SAPI}/v1/rwusd/history/redemptionHistory`]: { rows: [], total: 0 },
  // 查询期间，这笔订单从 PURCHASE_SUCCESS 变成了 SETTLING。
  [`${DUAL}?status=PENDING`]: { total: 0, list: [] },
  [`${DUAL}?status=PURCHASE_SUCCESS`]: { total: 1, list: [dual] },
  [`${DUAL}?status=SETTLING`]: { total: 1, list: [dual] },
  [`${DUAL}?status=REFUNDING`]: { total: 0, list: [] },
  [`${SAPI}/v2/loan/flexible/ongoing/orders`]: {
    rows: [
      {
        loanCoin: "USDC",
        totalDebt: "100",
        collateralCoin: "BNB",
        collateralAmount: "49.27565492",
        currentLTV: "0.57",
      },
    ],
    total: 1,
  },
  [`${SAPI}/v1/margin/account`]: { created: true, userAssets: [margin("BTC", "0.004995")] },
  [`${SAPI}/v1/margin/isolated/account`]: {
    assets: [
      { baseAsset: margin("BTC", "0.1"), quoteAsset: margin("USDT", "-50"), symbol: "BTCUSDT" },
    ],
  },
  [UM]: {
    totalMarginBalance: "28.72469206",
    assets: [
      {
        asset: "USDT",
        walletBalance: "33.72469206",
        unrealizedProfit: "-10",
        marginBalance: "23.72469206",
      },
      { asset: "LDUSDT", walletBalance: "5", unrealizedProfit: "0", marginBalance: "5" },
    ],
    positions: [{ symbol: "BTCUSDT", notional: "90000" }],
  },
  [CM]: {
    assets: [
      {
        asset: "BTC",
        walletBalance: "0.00241969",
        unrealizedProfit: "0",
        marginBalance: "0.00241969",
      },
    ],
    positions: [],
  },
};

describeProvider(binance, {
  credentials,
  replies,
  accountIds: ["354937868"],
  expected: {
    "cash:EUR": "20",
    "crypto:AVAX": "1",
    "crypto:AXS": "354.32432928",
    "crypto:BNB": "2",
    "crypto:BTC": "3.10741469",
    "crypto:ETH": "3.4",
    "crypto:LDO": "3",
    "crypto:SOL": "3",
    "crypto:USDC": "-100",
    "crypto:USDT": "389.15430719",
    "crypto:WBETH": "1.1",
  },
  // 用格式不对的 key 请求真实接口得到的。
  credentialsRejected: { status: 400, body: { code: -2014, msg: "API-key format invalid." } },
  rateLimited: {
    status: 418,
    headers: { "retry-after": "600" },
    body: { code: -1003, msg: "Way too much request weight used; IP banned until 1798046978953." },
  },
});

async function fetchPositions(overrides: Replies = {}, base = replies) {
  const { fetch, requests } = replay({ ...base, ...overrides });
  const snapshot = await binance.fetchPositions(createContext(credentials, fetch));
  return { ...snapshot, totals: summarize(snapshot.positions), requests };
}

test("签名和官方文档示例一致", () => {
  const url = new URL(
    "/api/v3/order?symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000",
    "https://api.binance.com",
  );
  const headers = binanceExchange.sign(url, new Date(1499827319559), credentials);
  expect(headers).toEqual({ "X-MBX-APIKEY": credentials.apiKey });
  expect(url.searchParams.get("timestamp")).toBe("1499827319559");
  expect(url.searchParams.get("signature")).toBe(
    "c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71",
  );
});

test("签名包含编码后的查询参数", () => {
  const url = new URL("https://api.binance.com/x");
  url.searchParams.set("fromEmail", "a+b@example.com");
  binanceExchange.sign(url, new Date(1499827319559), credentials);
  // echo -n "fromEmail=a%2Bb%40example.com&timestamp=1499827319559" | openssl dgst -sha256 -hmac …
  expect(url.search).toBe(
    "?fromEmail=a%2Bb%40example.com&timestamp=1499827319559&signature=0d26ca3042ce41c36ebd0adbd1ca7274e277e1bd2d88b01bf60fb6c7130d924b",
  );
});

test("-2015 不区分原因，提示里写出接口、IP 和所有可能", async () => {
  const body = {
    code: -2015,
    msg: "Invalid API-key, IP, or permissions for action, request ip: 203.0.113.7",
  };
  const error: Error = await fetchPositions({ [UM]: { status: 401, body } }).then(
    () => expect.fail("没有报错"),
    (cause: Error) => cause,
  );
  expect(error).toBeInstanceOf(CredentialsError);
  for (const part of ["删除或过期", "/fapi/v3/account", "读取权限", "203.0.113.7", "白名单"]) {
    expect(error.message).toContain(part);
  }
});

test("地区限制说明原因", async () => {
  // 美国的服务器请求真实接口得到的。
  const body = {
    code: 0,
    msg: "Service unavailable from a restricted location according to 'b. Eligibility' in https://www.binance.com/en/terms.",
  };
  await expect(fetchPositions({ [INFO]: { status: 451, body } })).rejects.toThrow("地区");
});

test("IP 被封禁时等到平台指定的时间", async () => {
  const banned = { status: 418, headers: { "retry-after": "7200" }, body: "" };
  const error = await fetchPositions({ [INFO]: banned }).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(RateLimitedError);
  const wait = (error as RateLimitedError).retryAt.getTime() - Date.now();
  expect(Math.abs(wait - 7_200_000)).toBeLessThan(2_000);
});

test("总资产用平台给出的 USDT 估值", async () => {
  const { reportedTotal, requests } = await fetchPositions();
  expect(reportedTotal?.currency).toBe("USDT");
  expect(reportedTotal?.amount.toString()).toBe("339.96842752");
  const { url } = requests.find(({ name }) => name.endsWith("/wallet/balance"))!;
  expect(url.searchParams.get("quoteAsset")).toBe("USDT");
});

const info = (enabled: { margin?: boolean; future?: boolean; unified?: boolean }) => ({
  [INFO]: {
    isMarginEnabled: enabled.margin ?? false,
    isFutureEnabled: enabled.future ?? false,
    isPortfolioMarginRetailEnabled: enabled.unified ?? false,
  },
});
const tradingRequests = async (overrides: Replies) => {
  const { requests } = await fetchPositions(overrides);
  return requests.map(({ name }) => name).filter((name) => /margin|\/[fdp]api\//.test(name));
};

test("没有开通的杠杆和合约不查询", async () => {
  expect(await tradingRequests(info({}))).toEqual([]);
  expect(await tradingRequests(info({ future: true }))).toEqual([UM, CM]);
});

const unified = {
  asset: "USDT",
  totalWalletBalance: "126.72469206",
  crossMarginAsset: "103.00000000",
  crossMarginBorrowed: "10.00000000",
  crossMarginFree: "100.00000000",
  crossMarginInterest: "0.72469206",
  crossMarginLocked: "3.00000000",
  umWalletBalance: "0.00000000",
  umUnrealizedPNL: "23.72469206",
  cmWalletBalance: "23.72469206",
  cmUnrealizedPNL: "",
  updateTime: 1617939110373,
  negativeBalance: "0",
};

test("统一账户只查一次，不再单独查全仓和合约", async () => {
  const overrides = { ...info({ margin: true, future: true, unified: true }), [PAPI]: [unified] };
  expect(await tradingRequests(overrides)).toEqual([PAPI, `${SAPI}/v1/margin/isolated/account`]);
  const [before, after] = await Promise.all([
    fetchPositions(info({ margin: true })),
    fetchPositions(overrides),
  ]);
  const usdt = ({ totals }: typeof before) => new Decimal(totals["crypto:USDT"]!);
  // 100 + 3 − 10 − 0.72469206 + 23.72469206 + 23.72469206
  expect(usdt(after).minus(usdt(before)).toString()).toBe("139.72469206");
});

test("没有开通全仓杠杆不算失败，其他错误码算", async () => {
  const path = `${SAPI}/v1/margin/account`;
  const reply = (code: number) => ({ [path]: { status: 400, body: { code, msg: "" } } });
  await expect(fetchPositions(reply(-3003))).resolves.toBeDefined();
  await expect(fetchPositions(reply(-3000))).rejects.toThrow("-3000");
});

test("双币投资从扣款到结算、退款完成前都算", async () => {
  for (const status of ["PENDING", "PURCHASE_SUCCESS", "SETTLING", "REFUNDING"]) {
    const { totals } = await fetchPositions({
      [`${DUAL}?status=PURCHASE_SUCCESS`]: { total: 0, list: [] },
      [`${DUAL}?status=SETTLING`]: { total: 0, list: [] },
      [`${DUAL}?status=${status}`]: { total: 1, list: [{ ...dual, investCoin: "DUAL" }] },
    });
    expect(totals["crypto:DUAL"], status).toBe("0.5");
  }
});

test("赎回途中的查询覆盖将近 3 个月", async () => {
  const { requests } = await fetchPositions();
  const spans = requests
    .filter(({ name }) => name.endsWith("/redemptionHistory"))
    .map(({ url }) => ["startTime", "endTime"].map((name) => Number(url.searchParams.get(name))))
    .map(([start, end]) => (end! - start!) / DAY);
  expect(spans).toEqual([89, 89, 89, 89]);
});

test("提醒多余的权限，只读的 key 不提醒", async () => {
  const path = `${SAPI}/v1/account/apiRestrictions`;
  const warnings = async (extra: object) =>
    (await fetchPositions({ [path]: { ...(replies[path] as object), ...extra } })).warnings;
  expect(await warnings({})).toEqual([]);
  expect((await warnings({ enableWithdrawals: true }))?.[0]).toContain("提币权限");
  for (const name of [
    "enableSpotAndMarginTrading",
    "enableMargin",
    "enableFutures",
    "enableVanillaOptions",
    "enablePortfolioMarginTrading",
  ]) {
    expect((await warnings({ [name]: true }))?.[0], name).toContain("交易权限");
  }
});

const from = new Date("2026-12-10T00:00:00Z");
const to = new Date("2026-12-24T00:00:00Z");
const T = from.getTime() + DAY;

type Row = Record<string, unknown>;
type Failure = { code: number };
const done = (data: Row[]) => ({ code: "000000", message: "success", data, success: true });
/** 各接口的时间字段和文档写明的跨度上限。 */
const HISTORIES: Record<string, { at: string; days: number; wrap?: (rows: Row[]) => unknown }> = {
  "/sapi/v1/capital/deposit/hisrec": { at: "insertTime", days: 90 },
  "/sapi/v1/capital/withdraw/history": { at: "applyTime", days: 90 },
  "/sapi/v1/fiat/orders": { at: "createTime", days: 30, wrap: done },
  "/sapi/v1/fiat/payments": { at: "createTime", days: 30, wrap: done },
  "/sapi/v1/c2c/orderMatch/listUserOrderHistory": { at: "createTime", days: 30, wrap: done },
  "/sapi/v1/pay/transactions": { at: "transactionTime", days: 90, wrap: done },
  "/sapi/v1/sub-account/universalTransfer": {
    at: "createTimeStamp",
    days: 7,
    wrap: (result) => ({ result, totalCount: result.length }),
  },
  "/sapi/v1/sub-account/sub/transfer/history": { at: "time", days: 7 },
  "/sapi/v1/sub-account/transfer/subUserHistory": { at: "time", days: 30 },
};
const SUBS = "/sapi/v1/sub-account/list";
const timeOf = (value: unknown) =>
  typeof value === "string" ? Date.parse(`${value.replace(" ", "T")}Z`) : Number(value);

/** 按文档的跨度、分页和筛选参数返回记录。键可以带上筛选条件，例如“路径?type=1”。 */
function createHistory(data: Record<string, Row[] | Failure>) {
  const requests: { key: string; start: number; end: number }[] = [];
  const reject = ({ code }: Failure) => Response.json({ code, msg: "raw detail" }, { status: 400 });
  const fetchMock = async (input: URL | RequestInfo) => {
    const url = new URL(input as URL);
    const params = url.searchParams;
    if (url.pathname === SUBS) {
      const subs = data[SUBS] ?? [];
      return Array.isArray(subs) ? Response.json({ subAccounts: subs }) : reject(subs);
    }
    const { at, days, wrap = (rows: Row[]) => rows } = HISTORIES[url.pathname]!;
    const read = (...names: string[]) =>
      Number(names.map((name) => params.get(name)).find((value) => value !== null));
    const start = read("startTime", "beginTime", "startTimestamp");
    const end = read("endTime", "endTimestamp");
    const filter = ["transactionType", "tradeType", "type", "fromEmail"].find((n) => params.has(n));
    const key = filter ? `${url.pathname}?${filter}=${params.get(filter)}` : url.pathname;
    requests.push({ key, start, end });
    if (!(end - start < days * DAY)) return reject({ code: -1127 });
    const rows = data[key] ?? [];
    if (!Array.isArray(rows)) return reject(rows);
    const size = read("limit", "rows");
    const skip = params.has("offset") ? read("offset") : (read("page") - 1) * size || 0;
    const page = rows
      .filter((row) => timeOf(row[at]) >= start && timeOf(row[at]) <= end)
      .toSorted((a, b) => timeOf(b[at]) - timeOf(a[at]))
      .slice(skip, skip + size);
    return Response.json(wrap(page));
  };
  return { fetch: fetchMock as typeof fetch, requests };
}

async function fetchFlows(data: Record<string, Row[] | Failure>, range = { from, to }) {
  const { fetch, requests } = createHistory(data);
  const flows = await binance.fetchCashFlows!(createContext(credentials, fetch), range);
  return {
    requests,
    flows: flows.map(({ externalId, instrument, amount, occurredAt }) => [
      externalId,
      instrument.symbol,
      amount.toString(),
      occurredAt.getTime(),
    ]),
  };
}

test("每段查询不超过接口允许的跨度，各段连起来没有空隙", async () => {
  const start = new Date(to.getTime() - 400 * DAY);
  const data = { [SUBS]: [{ email: "sub@example.com" }] };
  const { requests } = await fetchFlows(data, { from: start, to });
  const spans = Map.groupBy(requests, ({ key }) => key);
  expect(spans.size).toBe(12);
  for (const [key, list] of spans) {
    const ordered = list.toSorted((a, b) => a.start - b.start);
    // C2C 只保留最近 6 个月。
    if (key.includes("/c2c/")) expect(ordered[0]!.start).toBe(to.getTime() - 180 * DAY);
    else expect(ordered[0]!.start, key).toBeLessThanOrEqual(start.getTime());
    expect(ordered.at(-1)!.end, key).toBe(to.getTime());
    ordered.slice(1).forEach((span, i) => expect(span.start, key).toBe(ordered[i]!.end + 1));
  }
});

test("日常更新不用等限流，跨度长时法币记录每 30 秒查两次", async () => {
  await fetchFlows({}, { from: new Date(to.getTime() - 7 * DAY), to });
  const longest = () => Math.max(0, ...vi.mocked(sleep).mock.calls.map(([delay]) => delay ?? 0));
  expect(longest()).toBeLessThan(1_000);
  await fetchFlows({}, { from: new Date(to.getTime() - 40 * DAY), to });
  expect(longest()).toBeGreaterThan(29_000);
});

const DEPOSITS = "/sapi/v1/capital/deposit/hisrec";
const depositRow = (id: string, extra: object = {}) => ({
  id,
  amount: "0.001",
  coin: "BNB",
  network: "BNB",
  status: 1,
  insertTime: T,
  completeTime: T + 60_000,
  transferType: 0,
  ...extra,
});

test("充值只算已入账的，优先用完成时间", async () => {
  const { flows } = await fetchFlows({
    [DEPOSITS]: [
      depositRow("done"),
      depositRow("locked", { status: 6, completeTime: null, coin: "BETH" }),
      ...[0, 2, 7, 8].map((status) => depositRow(`status-${status}`, { status })),
    ],
  });
  expect(flows).toEqual([
    ["deposit:done", "BNB", "0.001", T + 60_000],
    ["deposit:locked", "ETH", "0.001", T],
  ]);
});

test("一页放不下时翻页取全", async () => {
  const rows = Array.from({ length: 2_300 }, (_, i) => depositRow(`${i}`, { insertTime: T + i }));
  const { flows, requests } = await fetchFlows({ [DEPOSITS]: rows });
  expect(new Set(flows.map(([id]) => id)).size).toBe(2_300);
  expect(requests.filter(({ key }) => key === DEPOSITS)).toHaveLength(3);
});

test("开始时间之前创建、之后才完成的不会漏掉，范围以外的不算", async () => {
  const early = { insertTime: from.getTime() - 5 * DAY };
  const { flows } = await fetchFlows({
    [DEPOSITS]: [
      depositRow("late", { ...early, completeTime: T }),
      depositRow("in-first-snapshot", { ...early, completeTime: from.getTime() }),
      depositRow("last", { completeTime: to.getTime() }),
      depositRow("later", { completeTime: to.getTime() + 1 }),
    ],
  });
  expect(flows.map(([id]) => id)).toEqual(["deposit:last", "deposit:late"]);
});

test("提现加上手续费，只算完成的，时间按 UTC 解析", async () => {
  const row = (id: string, extra: object = {}) => ({
    id,
    amount: "8.91000000",
    transactionFee: "0.004",
    coin: "USDT",
    status: 6,
    applyTime: "2026-12-12 11:12:02",
    completeTime: "2026-12-12 16:52:41",
    transferType: 0,
    ...extra,
  });
  const { flows } = await fetchFlows({
    "/sapi/v1/capital/withdraw/history": [
      row("done"),
      ...[0, 1, 2, 3, 4, 5, 7].map((status) =>
        row(`status-${status}`, { status, completeTime: "" }),
      ),
    ],
  });
  expect(flows).toEqual([
    ["withdrawal:done", "USDT", "-8.914", Date.parse("2026-12-12T16:52:41Z")],
  ]);
});

test("法币充值按到账金额，提现加上手续费", async () => {
  const row = (orderNo: string, status = "Successful") => ({
    orderNo,
    fiatCurrency: "EUR",
    indicatedAmount: "101.50",
    amount: "100.00",
    totalFee: "1.50",
    method: "BankAccount",
    status,
    createTime: T,
    updateTime: T + 1_000,
  });
  const unfinished = ["Processing", "Failed", "Refunding", "Refunded", "Refund Failed", "Expired"];
  const { flows } = await fetchFlows({
    "/sapi/v1/fiat/orders?transactionType=0": [row("in"), ...unfinished.map((s) => row(s, s))],
    "/sapi/v1/fiat/orders?transactionType=1": [row("out", "Finished")],
  });
  expect(flows).toEqual([
    ["fiat-deposit:in", "EUR", "100", T + 1_000],
    ["fiat-withdrawal:out", "EUR", "-101.5", T + 1_000],
  ]);
});

test("刷卡买币算入金，用法币余额买币不算", async () => {
  const row = (orderNo: string, extra: object = {}) => ({
    orderNo,
    sourceAmount: "20.0",
    fiatCurrency: "EUR",
    obtainAmount: "4.462",
    cryptoCurrency: "LUNA",
    totalFee: "0.2",
    price: "4.437472",
    status: "Completed",
    paymentMethod: "Credit Card",
    createTime: T,
    updateTime: T,
    ...extra,
  });
  const { flows } = await fetchFlows({
    "/sapi/v1/fiat/payments?transactionType=0": [
      row("card"),
      row("cash", { paymentMethod: "Cash Balance" }),
      row("failed", { status: "Failed" }),
    ],
  });
  expect(flows).toEqual([["fiat-purchase:card", "LUNA", "4.462", T]]);
});

test("法币接口没有记录时不带 data，只有 total 为 0 才当作没有记录", async () => {
  const read = (extra: object) => {
    const { fetch } = createHistory({});
    const fetchMock = async (input: URL | RequestInfo, init?: RequestInit) =>
      new URL(input as URL).pathname === "/sapi/v1/fiat/payments"
        ? Response.json({ code: "000000", message: "success", success: true, ...extra })
        : fetch(input, init);
    const ctx = createContext(credentials, fetchMock as typeof globalThis.fetch);
    return binance.fetchCashFlows!(ctx, { from, to });
  };
  expect(await read({ total: 0 })).toEqual([]);
  expect(await read({ total: 0, data: null })).toEqual([]);
  await expect(read({ total: 1 })).rejects.toThrow("返回格式和预期不同：data");
  await expect(read({})).rejects.toThrow("返回格式和预期不同：data");
});

test("C2C 按自己的角色扣手续费，只算完成的", async () => {
  const row = (orderNumber: string, extra: object = {}) => ({
    orderNumber,
    asset: "USDT",
    fiat: "CNY",
    amount: "5000.00000000",
    totalPrice: "33400.00000000",
    orderStatus: "COMPLETED",
    createTime: T,
    commission: "5",
    takerCommission: "0.05",
    advertisementRole: "MAKER",
    ...extra,
  });
  const path = "/sapi/v1/c2c/orderMatch/listUserOrderHistory";
  const { flows } = await fetchFlows({
    [`${path}?tradeType=BUY`]: [
      row("1", { tradeType: "BUY" }),
      row("2", { tradeType: "BUY", advertisementRole: "TAKER" }),
      row("3", { tradeType: "BUY", orderStatus: "CANCELLED" }),
    ],
    [`${path}?tradeType=SELL`]: [row("4", { tradeType: "SELL" })],
  });
  expect(flows.map(([id, , amount]) => [id, amount])).toEqual([
    ["c2c:1", "4995"],
    ["c2c:2", "4999.95"],
    ["c2c:4", "-5005"],
  ]);
});

const PAY = "/sapi/v1/pay/transactions";
const payRow = (transactionId: string, extra: object = {}) => ({
  orderType: "C2C",
  transactionId,
  transactionTime: T,
  amount: "-23.72469206",
  currency: "BNB",
  fundsDetail: [{ currency: "USDT", amount: "1.2", walletAssetCost: { "1": "0.6", "2": "0.6" } }],
  ...extra,
});

test("Pay 按实际扣款的币种记录，不算银行卡付的部分", async () => {
  const card = [{ currency: "EUR", amount: "10", walletAssetCost: { "1": "4", "4": "6" } }];
  const { flows } = await fetchFlows({
    [PAY]: [
      payRow("sent"),
      payRow("received", { amount: "5", fundsDetail: [{ currency: "USDT", amount: "5" }] }),
      payRow("card", { orderType: "PAY", amount: "-10", fundsDetail: card }),
    ],
  });
  expect(flows).toEqual([
    ["pay:C2C:sent:USDT", "USDT", "-1.2", T],
    ["pay:C2C:received:USDT", "USDT", "5", T],
    ["pay:PAY:card:EUR", "EUR", "-4", T],
  ]);
});

test("Pay 没有页码，记录多时缩短时间范围取全", async () => {
  const rows = Array.from({ length: 350 }, (_, i) => payRow(`${i}`, { transactionTime: T + i }));
  const { flows } = await fetchFlows({ [PAY]: rows });
  expect(new Set(flows.map(([id]) => id)).size).toBe(350);
  expect(flows).toHaveLength(350);
});

const MASTER = "main@example.com";
const universal = (tranId: number, fromEmail: string, toEmail: string, extra: object = {}) => ({
  tranId,
  fromEmail,
  toEmail,
  asset: "BNB",
  amount: "0.01",
  createTimeStamp: T,
  fromAccountType: "USDT_FUTURE",
  toAccountType: "SPOT",
  status: "SUCCESS",
  ...extra,
});

test("主账户只记和子账户之间的划转，两个接口都有的只算一次", async () => {
  const [a, b] = ["a@example.com", "b@example.com"];
  const spot = { from: MASTER, to: a, asset: "BTC", qty: "10", status: "SUCCESS", time: T };
  const path = "/sapi/v1/sub-account/universalTransfer";
  const { flows } = await fetchFlows({
    [SUBS]: [{ email: a }, { email: b }],
    [path]: [
      universal(1, MASTER, a),
      universal(2, MASTER, MASTER),
      universal(3, MASTER, a, { status: "PROCESS" }),
    ],
    [`${path}?fromEmail=${a}`]: [universal(4, a, MASTER), universal(5, a, b)],
    "/sapi/v1/sub-account/sub/transfer/history": [
      { ...spot, tranId: 1, asset: "BNB", qty: "0.01" },
      { ...spot, tranId: 6 },
    ],
  });
  expect(flows.toSorted(([x], [y]) => String(x).localeCompare(String(y)))).toEqual([
    ["transfer:1", "BNB", "-0.01", T],
    ["transfer:4", "BNB", "0.01", T],
    ["transfer:6", "BTC", "-10", T],
  ]);
});

const OWN = "/sapi/v1/sub-account/transfer/subUserHistory";

test("子账户查自己的划转，主账户专用的接口不算失败", async () => {
  const row = { counterParty: "master", asset: "BTC", qty: "1", status: "SUCCESS", time: T };
  const onlyMain = { code: -4006 };
  const { flows } = await fetchFlows({
    [SUBS]: onlyMain,
    [PAY]: onlyMain,
    [`${OWN}?type=1`]: [{ ...row, tranId: 1 }],
    [`${OWN}?type=2`]: [
      { ...row, tranId: 2 },
      { ...row, tranId: 3, status: "PROCESS" },
    ],
  });
  expect(flows).toEqual([
    ["transfer-in:1", "BTC", "1", T],
    ["transfer-out:2", "BTC", "-1", T],
  ]);
});

test("没有子账户关系不算失败，其他错误码都算", async () => {
  const failing = (code: number) => ({ [SUBS]: { code }, [`${OWN}?type=1`]: { code } });
  for (const code of [-1002, -4006, -5012, -5021]) {
    expect((await fetchFlows(failing(code))).flows).toEqual([]);
  }
  await expect(fetchFlows(failing(-1000))).rejects.toThrow("-1000");
  for (const path of Object.keys(HISTORIES)) {
    if (path === OWN) continue;
    const filters = ["", "?transactionType=0", "?tradeType=SELL"];
    const data = Object.fromEntries(filters.map((f) => [path + f, { code: -1000 }]));
    const subs = { [SUBS]: [{ email: "sub@example.com" }] };
    await expect(fetchFlows({ ...subs, ...data }), path).rejects.toThrow("-1000");
  }
});

test("子账户的划转查询失败时，不会当成没有子账户", async () => {
  const path = "/sapi/v1/sub-account/universalTransfer";
  const data = { [SUBS]: [{ email: "sub@example.com" }], [path]: { code: -5021 } };
  await expect(fetchFlows(data)).rejects.toThrow("-5021");
});
