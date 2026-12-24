import { expect, test, vi } from "vite-plus/test";
import { Decimal } from "../../decimal";
import { CredentialsError, TemporaryError } from "../errors";
import { createContext, describeProvider, type Replies, replay, summarize } from "../testing";
import { bitgetExchange } from "./api";
import { bitget } from "./index";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));

const credentials = {
  apiKey: "bg_0123456789abcdef0123456789abcdef",
  secretKey: "22582BD0CFF14C41EDBF1AB98506286D",
  passphrase: "samplePassphrase1",
};
const HOST = "api.bitget.com";
const DAY = 24 * 3_600_000;
const NOW = Date.parse("2026-12-24T04:00:00Z");
const ok = (data: unknown) => ({ code: "00000", msg: "success", requestTime: 1, data });
const fail = (code: string, msg = "") => ({
  status: 400,
  body: { code, msg, requestTime: 1, data: null },
});

const tickers = ok(
  Object.entries({
    BTCUSDT: "46919.9",
    ETHUSDT: "1507.74",
    USDCUSDT: "1.00108",
    BGBUSDT: "1.2218",
    BGSOLUSDT: "69.77",
    RNVDAUSDT: "190.5",
    HALTUSDT: "0",
  }).map(([symbol, lastPr]) => ({ symbol, lastPr })),
);

/** 字段取自官方文档的示例。联合保证金的负数权益来自“获取单个交易对账户信息”的示例。 */
const classic: Replies = {
  [`GET ${HOST}/api/v3/account/info`]: fail("40084"),
  [`GET ${HOST}/api/v2/spot/account/info`]: ok({
    userId: "1001",
    parentId: 1,
    ips: "127.0.0.1",
    authorities: ["coor", "cpor", "stor", "smor", "wtor", "taxr"],
  }),
  [`GET ${HOST}/api/v2/spot/market/tickers`]: tickers,
  [`GET ${HOST}/api/v2/account/all-account-balance`]: ok([
    { accountType: "spot", usdtBalance: "326883.9190752508" },
    { accountType: "futures", usdtBalance: "280108.503808983783" },
    { accountType: "funding", usdtBalance: "0" },
    { accountType: "earn", usdtBalance: "142313.7" },
    { accountType: "bots", usdtBalance: "210.585022843422" },
    { accountType: "margin", usdtBalance: "54616.35774218" },
  ]),
  [`GET ${HOST}/api/v2/spot/account/assets`]: ok([
    { coin: "USDT", available: "100", frozen: "5", locked: "1", limitAvailable: "2", uTime: "1" },
    { coin: "BTC", available: "1", frozen: "0", locked: "0", limitAvailable: "0", uTime: "1" },
    { coin: "rNVDA", available: "2", frozen: "0", locked: "0", limitAvailable: "0", uTime: "1" },
    { coin: "BGSOL", available: "1.5", frozen: "0", locked: "0", limitAvailable: "0", uTime: "1" },
  ]),
  [`GET ${HOST}/api/v2/account/funding-assets`]: ok([
    { coin: "USDT", available: "326", frozen: "", usdtValue: "326" },
  ]),
  [`GET ${HOST}/api/v2/mix/account/accounts?productType=USDT-FUTURES`]: ok([
    {
      marginCoin: "USDT",
      available: "-4500.10469626",
      crossedMaxAvailable: "82755.86971252",
      accountEquity: "-4767.74182959",
      unrealizedPL: "-267.6371333333333385",
      unionTotalMargin: "88000",
      assetList: [
        { coin: "BTC", balance: "1.2", available: "1.2" },
        { coin: "ETH", balance: "3", available: "3" },
        { coin: "USDT", balance: "-4500.10469626", available: "0" },
      ],
      isolatedMargin: null,
      assetMode: "union",
    },
  ]),
  [`GET ${HOST}/api/v2/mix/account/accounts?productType=COIN-FUTURES`]: ok([
    {
      marginCoin: "BTC",
      available: "0.09",
      accountEquity: "0.1",
      unrealizedPL: "",
      assetList: [{ coin: "ETH", balance: "9", available: "9" }],
      assetMode: "single",
    },
  ]),
  [`GET ${HOST}/api/v2/mix/account/accounts?productType=USDC-FUTURES`]: ok([
    { marginCoin: "USDC", available: "50", accountEquity: "50", assetMode: "single" },
  ]),
  [`GET ${HOST}/api/v2/margin/crossed/account/assets`]: ok([
    { coin: "USDT", totalAmount: "12", borrow: "11.9", interest: "0", net: "0.1", coupon: "0" },
  ]),
  [`GET ${HOST}/api/v2/margin/isolated/account/assets`]: ok([
    { symbol: "BTCUSDT", coin: "BTC", totalAmount: "2", borrow: "1.5", interest: "0", net: "0.5" },
  ]),
  [`GET ${HOST}/api/v2/account/bot-assets?accountType=futures`]: ok([
    { coin: "USDT", available: "84.61136285", equity: "140.94936285", bonus: "0", frozen: "0" },
  ]),
  [`GET ${HOST}/api/v2/account/bot-assets?accountType=spot`]: ok([
    { coin: "BGB", available: "10", frozen: "2", usdtValue: "14.6" },
  ]),
  [`GET ${HOST}/api/v2/earn/account/assets`]: ok([
    { coin: "BTC", amount: "0.10000000" },
    { coin: "USDT", amount: "400.00000000" },
  ]),
  [`GET ${HOST}/api/v2/earn/loan/debts`]: ok({
    pledgeInfos: [{ coin: "USDT", amount: "28826.61539642", amountUsdt: "28826.61" }],
    loanInfos: [{ coin: "ETH", amount: "11.00002748", amountUsdt: "18730.85" }],
  }),
  [`GET ${HOST}/api/v2/earn/elite/assets`]: ok({
    resultList: [
      { productId: "1", productCoin: "BGUSD", holdingAmount: "3.23436056" },
      { productId: "2", productCoin: "BGSOL", holdingAmount: "2" },
    ],
  }),
};

const REGISTERED = NOW - 200 * DAY;
const savingsRow = (productId: string, orderId: string, coin: string, holdAmount: string) => ({
  productId,
  orderId,
  productCoin: coin,
  interestCoin: coin,
  holdAmount,
  status: "in_holding",
});

const unified: Replies = {
  [`GET ${HOST}/api/v3/account/info`]: ok({
    userId: "1001",
    parentId: "",
    ips: "",
    permType: "read-only",
    permissions: ["uta_mgt", "uta_trade"],
    regisTime: String(REGISTERED),
  }),
  [`GET ${HOST}/api/v2/spot/market/tickers`]: tickers,
  [`GET ${HOST}/api/v3/account/settings`]: ok({ uid: "1001", accountMode: "hybrid" }),
  [`GET ${HOST}/api/v3/account/assets`]: ok({
    accountEquity: "11.13919278",
    usdtEquity: "11.13921165",
    assets: [
      { coin: "USDT", equity: "6.19300826", usdValue: "6.19299777", debt: "0", bonus: "10" },
      { coin: "BGB", equity: "1.15582129", usdValue: "4.94618029", debt: "0", bonus: "0" },
      { coin: "BTC", equity: "-0.5", usdValue: "-23459.95", debt: "0.5", bonus: "0" },
    ],
  }),
  [`GET ${HOST}/api/v3/account/funding-assets`]: ok([
    { coin: "BGB", available: "0.01", frozen: "0", balance: "0.01" },
    { coin: "USDT", available: "0", frozen: "0.04", balance: "0.04" },
  ]),
  [`GET ${HOST}/api/v3/earn/savings/account`]: ok({
    btcAmount: "0.02",
    usdtAmount: "900",
    usdtTotalEarning: "1",
  }),
  // 每个时间段都返回同样的内容，持仓只能算一次。
  [`GET ${HOST}/api/v3/earn/savings/assets?periodType=flexible`]: ok({
    resultList: [savingsRow("p1", "", "BGB", "100.000"), savingsRow("p2", "", "USDT", "7")],
    endId: "1",
  }),
  [`GET ${HOST}/api/v3/earn/savings/assets?periodType=fixed`]: ok({
    resultList: [
      savingsRow("p3", "o1", "USDT", "20"),
      savingsRow("p3", "o2", "USDT", "30"),
      savingsRow("p4", "o3", "ETH", "0.5"),
    ],
    endId: "1",
  }),
  [`GET ${HOST}/api/v3/earn/sharkfin/account`]: ok({
    btcSubscribeAmount: "0.001",
    usdtSubscribeAmount: "46.9",
  }),
  [`GET ${HOST}/api/v3/earn/cashplus/positions`]: ok({ balance: "100.00", totalProfit: "0.05" }),
  [`GET ${HOST}/api/v3/loan/debts`]: ok({
    pledgeInfos: [{ coin: "BGB", amount: "1.02556765", amountUsdt: "3.03" }],
    loanInfos: [{ coin: "USDT", amount: "2.00009297", amountUsdt: "2.01" }],
  }),
  [`GET ${HOST}/api/v3/earn/elite-assets`]: ok({
    resultList: [{ productId: "1", productCoin: "BGUSD", holdingAmount: "3.23436056" }],
  }),
};

// 状态码和内容是用假 key 请求真实接口、以及触发真实限流得到的。
const credentialsRejected = {
  status: 400,
  body: { code: "40037", msg: "Apikey does not exist", requestTime: 1798046348118, data: null },
};
const rateLimited = {
  status: 429,
  body: { code: "429", msg: "Too Many Requests", requestTime: 1798046501018, data: null },
};

describeProvider(
  { ...bitget, name: "Bitget 经典账户" },
  {
    credentials,
    replies: classic,
    accountIds: ["1001"],
    expected: {
      "crypto:BGB": "12",
      "crypto:BGSOL": "2",
      "crypto:BTC": "2.9",
      "crypto:ETH": "-8.00002748",
      "crypto:RNVDA": "2",
      "crypto:USDC": "53.23436056",
      "crypto:USDT": "25033.92292968",
    },
    credentialsRejected,
    rateLimited,
  },
);

describeProvider(
  { ...bitget, name: "Bitget 统一账户" },
  {
    credentials,
    replies: unified,
    accountIds: ["1001"],
    expected: {
      "cash:USD": "100",
      "crypto:BGB": "102.19138894",
      "crypto:BTC": "-0.5",
      "crypto:ETH": "0.5",
      "crypto:USDC": "3.23436056",
      "crypto:USDT": "108.13291529",
    },
    credentialsRejected,
    rateLimited,
  },
);

const fetchPositions = (replies: Replies, overrides: Replies = {}) =>
  bitget.fetchPositions(createContext(credentials, replay({ ...replies, ...overrides }).fetch));
const authorities = (...names: string[]) => ({
  [`GET ${HOST}/api/v2/spot/account/info`]: ok({ userId: "1001", authorities: names }),
});

test("签名和用 openssl 独立算出的一致", () => {
  const sign = (path: string) =>
    bitgetExchange.sign(new URL(path, `https://${HOST}`), new Date(1684814440729), credentials);
  expect(sign("/api/v2/mix/account/account?marginCoin=usdt&symbol=btcusdt")).toEqual({
    "ACCESS-KEY": credentials.apiKey,
    "ACCESS-SIGN": "gIpfIdEK8WjFNJqMBRBLv6oy+7hctf2mIH8zDrlVEWg=",
    "ACCESS-TIMESTAMP": "1684814440729",
    "ACCESS-PASSPHRASE": credentials.passphrase,
  });
  expect(sign("/api/v2/spot/account/info")["ACCESS-SIGN"]).toBe(
    "H3IxI4YWfUcmTSPsiyIarpD37v3MlyviG6IaI+h2lhw=",
  );
});

test("两种账户只用各自版本的接口", async () => {
  const paths = async (replies: Replies) => {
    const { fetch, requests } = replay(replies);
    await bitget.fetchPositions(createContext(credentials, fetch));
    return requests.map(({ url }) => url.pathname);
  };
  expect((await paths(classic)).filter((path) => path.startsWith("/api/v3/"))).toEqual([
    "/api/v3/account/info",
  ]);
  expect((await paths(unified)).filter((path) => path.startsWith("/api/v2/"))).toEqual([
    "/api/v2/spot/market/tickers",
  ]);
});

test("带上平台的行情，稳定币和没有成交价的币不带", async () => {
  const { positions } = await fetchPositions(classic, {
    [`GET ${HOST}/api/v2/earn/account/assets`]: ok([
      { coin: "HALT", amount: "1" },
      { coin: "EUR", amount: "1" },
    ]),
  });
  const prices = Object.fromEntries(
    positions.map((position) => [
      position.instrument.symbol,
      "price" in position ? position.price?.toString() : undefined,
    ]),
  );
  expect(prices).toEqual({
    BGB: "1.2218",
    BGSOL: "69.77",
    BTC: "46919.9",
    ETH: "1507.74",
    EUR: undefined,
    HALT: undefined,
    RNVDA: "190.5",
    USDC: "1.00108",
    USDT: undefined,
  });
});

test("经典账户的总额是平台各账户估值之和，再加上质押借贷", async () => {
  const { reportedTotal } = await fetchPositions(classic);
  expect(reportedTotal?.currency).toBe("USDT");
  expect(reportedTotal?.amount.toString()).toBe("814228.825649258005");
});

test("统一账户的总额用平台给出的权益和理财估值，漏掉理财时能发现", async () => {
  const empty = ok({ resultList: [], endId: "" });
  const { reportedTotal } = await fetchPositions(unified, {
    [`GET ${HOST}/api/v3/earn/savings/assets?periodType=flexible`]: empty,
    [`GET ${HOST}/api/v3/earn/savings/assets?periodType=fixed`]: empty,
  });
  // 11.13919278 + 900 + 资金账户 0.052218 + 鲨鱼鳍 46.9 + Cash+ 100 + 借贷 + BGUSD
  const loan = new Decimal("1.02556765").times("1.2218").minus("2.00009297");
  const elite = new Decimal("3.23436056").times("1.00108");
  const expected = new Decimal("1058.09141078").plus(loan).plus(elite);
  expect(reportedTotal?.currency).toBe("USD");
  expect(reportedTotal?.amount.toString()).toBe(expected.toString());
});

test("资金账户里有估不出价的币时，不核对总额", async () => {
  const { reportedTotal } = await fetchPositions(unified, {
    [`GET ${HOST}/api/v3/account/funding-assets`]: ok([{ coin: "HALT", balance: "1" }]),
  });
  expect(reportedTotal).toBeUndefined();
});

test("简单赚币从注册那天开始分段查，每段不超过三个月", async () => {
  const { fetch, requests } = replay(unified);
  await bitget.fetchPositions(createContext(credentials, fetch));
  const ranges = requests
    .filter(({ name }) => name.endsWith("?periodType=fixed"))
    .map(({ url }) => ["startTime", "endTime"].map((key) => Number(url.searchParams.get(key))));
  expect(ranges).toHaveLength(3);
  expect(ranges[0]![0]).toBe(REGISTERED);
  expect(ranges.at(-1)![1]).toBe(NOW);
  for (const [i, [start, end]] of ranges.entries()) {
    expect(end! - start!).toBeLessThan(89 * DAY);
    if (i > 0) expect(start).toBe(ranges[i - 1]![1]! + 1);
  }
});

test("没有简单赚币时不逐段查询", async () => {
  const { fetch, requests } = replay({
    ...unified,
    [`GET ${HOST}/api/v3/earn/savings/account`]: ok({ usdtAmount: "0.00" }),
  });
  await bitget.fetchPositions(createContext(credentials, fetch));
  expect(requests.some(({ url }) => url.pathname.endsWith("/savings/assets"))).toBe(false);
});

test("余额里已经有链上精选的代币时不重复计算", async () => {
  const bgsol = async (holdingAmount: string) => {
    const { positions } = await fetchPositions(classic, {
      [`GET ${HOST}/api/v2/earn/elite/assets`]: ok({
        resultList: [{ productCoin: "BGSOL", holdingAmount }],
      }),
    });
    return summarize(positions)["crypto:BGSOL"];
  };
  expect(await bgsol("1.5")).toBe("1.5");
  expect(await bgsol("0")).toBe("1.5");
  expect(await bgsol("4")).toBe("4");
});

test("正在切换账户模式时不更新，避免两边都查不全", async () => {
  for (const accountMode of ["upgrading", "switching"]) {
    const result = fetchPositions(unified, {
      [`GET ${HOST}/api/v3/account/settings`]: ok({ accountMode }),
    });
    await expect(result).rejects.toThrow("正在切换账户模式");
    await expect(result).rejects.toBeInstanceOf(TemporaryError);
  }
});

const NOT_OPENED = ["40048", "40054", "40061", "40068", "40807", "45019", "50015", "50021"];
const OPTIONAL = {
  classic: [
    "/api/v2/account/funding-assets",
    "/api/v2/account/bot-assets?accountType=spot",
    "/api/v2/mix/account/accounts?productType=COIN-FUTURES",
    "/api/v2/margin/crossed/account/assets",
    "/api/v2/margin/isolated/account/assets",
    "/api/v2/earn/account/assets",
    "/api/v2/earn/loan/debts",
    "/api/v2/earn/elite/assets",
  ],
  unified: [
    "/api/v3/earn/savings/account",
    "/api/v3/earn/sharkfin/account",
    "/api/v3/earn/cashplus/positions",
    "/api/v3/loan/debts",
    "/api/v3/earn/elite-assets",
  ],
};

test("没有开通的产品算作没有数据，其他错误码算失败", async () => {
  for (const [replies, paths] of [
    [classic, OPTIONAL.classic],
    [unified, OPTIONAL.unified],
  ] as const) {
    for (const path of paths) {
      const reply = (code: string) => ({ [`GET ${HOST}${path}`]: fail(code) });
      for (const code of NOT_OPENED) {
        await expect(fetchPositions(replies, reply(code)), path).resolves.toBeDefined();
      }
      await expect(fetchPositions(replies, reply("40015")), path).rejects.toThrow("40015");
    }
  }
});

test("现货、资金账户和统一账户必须查到，不能当作没有开通", async () => {
  for (const [replies, path] of [
    [classic, "/api/v2/spot/account/assets"],
    [unified, "/api/v3/account/assets"],
    [unified, "/api/v3/account/funding-assets"],
  ] as const) {
    const result = fetchPositions(replies, { [`GET ${HOST}${path}`]: fail("40061") });
    await expect(result).rejects.toThrow("40061");
  }
});

test("提醒多余的权限，只读的 key 不提醒", async () => {
  const ofClassic = async (...names: string[]) =>
    (await fetchPositions(classic, authorities("taxr", ...names))).warnings;
  expect(await ofClassic("coor", "stor", "wtor", "chor", "p2pr", "pllr")).toEqual([]);
  expect(await ofClassic("stow", "coow", "wwow")).toEqual([
    "这个 API key 带有交易和提币权限，建议换成只读的 key。",
  ]);
  expect((await ofClassic("wtow"))?.[0]).toContain("划转权限");

  const ofUnified = async (permType: string, ...permissions: string[]) => {
    const info = { userId: "1001", permType, permissions, regisTime: String(REGISTERED) };
    return (await fetchPositions(unified, { [`GET ${HOST}/api/v3/account/info`]: ok(info) }))
      .warnings;
  };
  for (const permType of ["read-only", "read_only", "Read-only"]) {
    expect(await ofUnified(permType, "uta_mgt", "uta_trade"), permType).toEqual([]);
  }
  for (const permType of ["read-and-write", "read_write", "Read/Write"]) {
    const warnings = await ofUnified(permType, "uta_trade", "withdraw");
    expect(warnings?.[0], permType).toContain("交易和提币");
  }
});

test("经典账户的 key 不能查税务记录时，提醒 P2P 买卖识别不了", async () => {
  expect((await fetchPositions(classic, authorities("stor"))).warnings).toEqual([
    expect.stringContaining("P2P"),
  ]);
});

test("缺少读取权限、IP 不在白名单和地区限制分得清", async () => {
  const error = (code: string, msg?: string) =>
    fetchPositions(classic, { [`GET ${HOST}/api/v3/account/info`]: fail(code, msg) }).then(
      () => undefined,
      (cause: unknown) => cause as Error,
    );
  expect(await error("40014")).toBeInstanceOf(CredentialsError);
  expect((await error("40014"))?.message).toContain("读取权限");
  for (const code of ["40009", "40012", "40036"]) {
    expect(await error(code)).toBeInstanceOf(CredentialsError);
  }
  expect((await error("40038"))?.message).toContain("白名单");
  for (const code of ["40000", "40103"]) {
    expect((await error(code))?.message).toContain("所在的地区");
  }
});

test("本机时间不准时，用平台时间重新签名", async () => {
  const serverNow = Date.now() + 3_600_000;
  const { fetch } = replay({
    ...classic,
    [`GET ${HOST}/api/v2/public/time`]: ok({ serverTime: String(serverNow) }),
  });
  const strict = async (input: URL | RequestInfo, init?: RequestInit) => {
    const sent = new Headers(init?.headers).get("access-timestamp");
    if (sent && Math.abs(Number(sent) - serverNow) > 30_000) {
      const { status, body } = fail("40008", "Request timestamp expired");
      return Response.json(body, { status });
    }
    return fetch(input, init);
  };
  const { positions } = await bitget.fetchPositions(
    createContext(credentials, strict as typeof globalThis.fetch),
  );
  expect(positions.length).toBeGreaterThan(0);
});

const from = new Date("2026-12-10T00:00:00Z");
const to = new Date(NOW);
const T = from.getTime() + 3_600_000;

type Row = Record<string, string>;
type Rows = Record<string, Row[]>;

type Ledger = {
  /** 编号和时间的字段名，按经典账户接口的写法。 */
  id: string;
  time: string;
  /** 文档写明的最大时间跨度。 */
  days: number;
  /** 统一账户的接口改过名的字段。 */
  renamed?: Record<string, string>;
  page?: (rows: Row[], next: string) => unknown;
};

const listWithCursor = (list: Row[], cursor: string) => ({ list, cursor });
const walletV3 = { cTime: "createdTime", uTime: "updatedTime" };

const LEDGERS: Record<string, Ledger> = {
  "/api/v2/spot/wallet/deposit-records": { id: "orderId", time: "cTime", days: 90 },
  "/api/v2/spot/wallet/withdrawal-records": { id: "orderId", time: "cTime", days: 90 },
  "/api/v2/spot/account/sub-main-trans-record": { id: "transferId", time: "ts", days: 90 },
  "/api/v2/spot/account/bills": { id: "billId", time: "cTime", days: 90 },
  "/api/v2/tax/p2p-record": { id: "id", time: "ts", days: 30 },
  "/api/v3/account/deposit-records": {
    id: "orderId",
    time: "cTime",
    days: 90,
    renamed: walletV3,
  },
  "/api/v3/account/withdrawal-records": {
    id: "orderId",
    time: "cTime",
    days: 90,
    renamed: walletV3,
  },
  "/api/v3/account/sub-transfer-record": {
    id: "transferId",
    time: "ts",
    days: 90,
    renamed: { size: "amount", ts: "createdTime" },
    page: listWithCursor,
  },
  "/api/v3/account/funding-financial-records": {
    id: "id",
    time: "ts",
    days: 30,
    page: listWithCursor,
  },
};

/** 按文档分页：从新到旧，编号递减，时间跨度过大时报错。没有列出的接口返回持仓用的响应。 */
function serveLedgers(base: Replies, ledgers: Rows) {
  const requests: URL[] = [];
  const { fetch } = replay(base);
  const fetchMock = async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input as URL);
    requests.push(url);
    const { pathname, searchParams: query } = url;
    const ledger = LEDGERS[pathname];
    if (!ledger) return fetch(input, init);
    const [start, end] = [Number(query.get("startTime")), Number(query.get("endTime"))];
    const expired = pathname.endsWith("financial-records") && start < NOW - 90 * DAY;
    if (end - start > ledger.days * DAY || expired) {
      return Response.json(fail("00001").body, { status: 400 });
    }
    const before = query.get(pathname.startsWith("/api/v3/") ? "cursor" : "idLessThan");
    const limit = Number(query.get("limit"));
    const matched = (ledgers[pathname] ?? [])
      .filter((row) => Number(row[ledger.time]) >= start && Number(row[ledger.time]) <= end)
      .filter((row) =>
        ["role", "groupType"].every(
          (key) => !query.has(key) || !(key in row) || row[key] === query.get(key),
        ),
      )
      .filter((row) => !before || Number(row[ledger.id]) < Number(before))
      .toSorted((a, b) => Number(b[ledger.id]) - Number(a[ledger.id]));
    const page = matched.slice(0, limit);
    const cursor = matched.length > limit ? page.at(-1)![ledger.id]! : "";
    const rows = page.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [ledger.renamed?.[key] ?? key, value]),
      ),
    );
    return Response.json(ok(ledger.page?.(rows, cursor) ?? rows));
  };
  return { ctx: createContext(credentials, fetchMock as typeof globalThis.fetch), requests };
}

async function fetchFlows(base: Replies, ledgers: Rows, range = { from, to }) {
  const { ctx, requests } = serveLedgers(base, ledgers);
  const flows = await bitget.fetchCashFlows!(ctx, range);
  const changes = Object.fromEntries(
    flows.map(({ externalId, instrument, amount }) => [
      externalId,
      `${amount.toString()} ${instrument.symbol}`,
    ]),
  );
  // 同一笔钱不能记两次。
  expect(Object.keys(changes)).toHaveLength(flows.length);
  return { flows, changes, requests };
}

const wallet = (orderId: string, extra: Row = {}): Row => ({
  orderId,
  coin: "USDT",
  size: "10",
  status: "success",
  cTime: String(T),
  uTime: String(T + 60_000),
  ...extra,
});
const ACCOUNTS = [
  { name: "经典账户", base: classic, path: "/api/v2/spot/wallet" },
  { name: "统一账户", base: unified, path: "/api/v3/account" },
];

test.each(ACCOUNTS)(
  "$name：充值按到账时间，提现按提交时间，手续费已含在数量里",
  async ({ base, path }) => {
    const { flows, changes } = await fetchFlows(base, {
      [`${path}/deposit-records`]: [
        wallet("1", { dest: "on_chain" }),
        wallet("2", { dest: "internal_transfer", coin: "BGUSD", size: "3" }),
        wallet("3", { status: "pending" }),
        wallet("4", { status: "fail" }),
      ],
      [`${path}/withdrawal-records`]: [
        wallet("1", { fee: "-1.00000000" }),
        wallet("6", { dest: "internal_transfer", size: "5", fee: "0" }),
        wallet("7", { status: "pending" }),
        wallet("8", { status: "cancel" }),
      ],
    });
    expect(changes).toEqual({
      "deposit:1": "10 USDT",
      "deposit:2": "3 USDC",
      "withdrawal:1": "-10 USDT",
      "withdrawal:6": "-5 USDT",
    });
    const at = (id: string) => flows.find((flow) => flow.externalId === id)?.occurredAt.getTime();
    expect(at("deposit:1")).toBe(T + 60_000);
    expect(at("withdrawal:1")).toBe(T);
  },
);

test("开始时间之前创建、之后才到账的充值要算，之前提交的提现不算", async () => {
  const start = from.getTime();
  const pending = { cTime: String(start - 3_600_000), uTime: String(start + 60_000) };
  const { changes } = await fetchFlows(classic, {
    "/api/v2/spot/wallet/deposit-records": [
      wallet("1", pending),
      wallet("2", { ...pending, uTime: String(start) }),
      wallet("3", { uTime: String(NOW + 1) }),
    ],
    "/api/v2/spot/wallet/withdrawal-records": [wallet("4", pending)],
  });
  expect(changes).toEqual({ "deposit:1": "10 USDT" });
});

const transferRow = (
  transferId: string,
  fromUser: string,
  toUser: string,
  extra: Row = {},
): Row => {
  const [fromUserId, fromType] = fromUser.split("/") as [string, string];
  const [toUserId, toType] = toUser.split("/") as [string, string];
  const users = { fromUserId, fromType, toUserId, toType };
  return {
    transferId,
    coin: "USDT",
    status: "Successful",
    size: "20",
    ts: String(T),
    ...users,
    ...extra,
  };
};

test("经典账户和子账户之间的划转记为出入金，自己账户之间的不记", async () => {
  const path = "/api/v2/spot/account/sub-main-trans-record";
  const { changes, requests } = await fetchFlows(classic, {
    [path]: [
      transferRow("1", "1001/spot", "2002/usdt_futures", { newTransferId: "901" }),
      transferRow("2", "2002/spot", "1001/crossed_margin", { newTransferId: "902" }),
      transferRow("3", "1001/spot", "1001/usdt_futures", { newTransferId: "903" }),
      transferRow("4", "1001/p2p", "1001/spot", { newTransferId: "904" }),
      transferRow("5", "1001/spot", "2002/spot", { newTransferId: "905", status: "Failed" }),
      transferRow("6", "2002/spot", "3003/spot", { newTransferId: "906" }),
      transferRow("7", "2002/spot", "1001/spot", { newTransferId: "" }),
    ],
  });
  expect(changes).toEqual({
    "transfer:901": "-20 USDT",
    "transfer:902": "20 USDT",
    "transfer:7": "20 USDT",
  });
  const roles = requests.filter((url) => url.pathname === path);
  expect(roles.map((url) => url.searchParams.get("role"))).toEqual(["initiator", "receiver"]);
});

test("统一账户查不到 P2P 账户，和它之间的划转也记为出入金", async () => {
  const { changes } = await fetchFlows(unified, {
    "/api/v3/account/sub-transfer-record": [
      transferRow("1", "1001/spot", "1001/uta"),
      transferRow("2", "1001/unified", "1001/spot"),
      transferRow("3", "1001/p2p", "1001/spot"),
      transferRow("4", "1001/unified", "1001/p2p"),
      transferRow("5", "1001/uta", "2002/uta"),
      transferRow("6", "2002/spot", "1001/unified"),
      transferRow("7", "2002/spot", "1001/p2p"),
    ],
  });
  expect(changes).toEqual({
    "transfer:3": "20 USDT",
    "transfer:4": "-20 USDT",
    "transfer:5": "-20 USDT",
    "transfer:6": "20 USDT",
  });
});

test("升级成统一账户后，同一笔划转的编号不变，不会记两次", async () => {
  const before = await fetchFlows(classic, {
    "/api/v2/spot/account/sub-main-trans-record": [
      transferRow("182797214", "1001/spot", "2002/spot", { newTransferId: "1320888751047921664" }),
    ],
  });
  const after = await fetchFlows(unified, {
    "/api/v3/account/sub-transfer-record": [
      transferRow("1320888751047921664", "1001/spot", "2002/spot", { oldTransferId: "182797214" }),
    ],
  });
  expect(before.changes).toEqual(after.changes);
});

const classicBill = (billId: string, groupType: string, businessType: string, size: string) => ({
  billId,
  coin: "USDT",
  groupType,
  businessType,
  size,
  cTime: String(T),
});

test("经典账户的法币和 C2C 账单记为出入金，利息、返佣和划转不记", async () => {
  const { changes } = await fetchFlows(classic, {
    "/api/v2/spot/account/bills": [
      classicBill("1", "fait", "BUY", "100"),
      classicBill("2", "fait", "WITHDRAW", "-30"),
      classicBill("3", "c2c", "SELL", "-50"),
      classicBill("4", "c2c", "TRANSFER_IN", "50"),
      classicBill("5", "fait", "transfer_out", "-50"),
      classicBill("6", "deposit", "DEPOSIT", "10"),
      classicBill("7", "transfer", "TRANSFER_IN", "10"),
      classicBill("8", "financial", "BATCH_INTEREST_USER_IN", "1"),
      classicBill("9", "other", "REBATE_REWARDS", "1"),
    ],
  });
  expect(changes).toEqual({ "bill:1": "100 USDT", "bill:2": "-30 USDT", "bill:3": "-50 USDT" });
});

const p2pRow = (id: string, p2pTaxType: string, extra: Row = {}): Row => ({
  id,
  coin: "USDT",
  p2pTaxType,
  balance: "100",
  ts: String(T),
  ...extra,
});

test("P2P 买入为正，卖出为负，和自己账户之间的划转不记", async () => {
  const ledgers = {
    "/api/v2/tax/p2p-record": [
      p2pRow("1", "buy"),
      p2pRow("2", "sell"),
      p2pRow("3", "Sell", { balance: "-40" }),
      p2pRow("4", "transfer-in"),
      p2pRow("5", "transfer_out"),
    ],
  };
  expect((await fetchFlows(classic, ledgers)).changes).toEqual({
    "p2p:1": "100 USDT",
    "p2p:2": "-100 USDT",
    "p2p:3": "-40 USDT",
  });
  // 没有税务权限时不请求，否则整次更新都会失败。
  const { changes, requests } = await fetchFlows({ ...classic, ...authorities("stor") }, ledgers);
  expect(changes).toEqual({});
  expect(requests.some((url) => url.pathname.includes("/tax/"))).toBe(false);
});

const fundingBill = (id: string, groupType: string, type: string, amount: string): Row => ({
  id,
  coin: "USDT",
  groupType,
  type,
  amount,
  balance: "0",
  ts: String(T),
});

test("统一账户和查不到余额的产品之间的进出记为出入金", async () => {
  const pairs = [
    "strategy_open robot_close",
    "robot_account_transfer_out robot_account_transfer_in",
    "trend_subscribe trend_settle",
    "range_subscribe range_settle",
    "snowball_subscribe snowball_settle",
    "wealth_subscribe wealth_redeem",
    "spot_dca_subscribe spot_dca_redeem",
    "bgb_stake bgb_redeem",
    "on_chain_earn_stake on_chain_earn_redeem",
    "cfd_transfer_out cfd_transfer_in",
    "stock_deposit stock_withdraw",
    "pay pay_refund",
    "cross_site_transfer_out cross_site_transfer_in",
  ].map((pair) => pair.split(" ") as [string, string]);
  const rows = pairs.flatMap(([out, into], i) => [
    fundingBill(`${100 + i}`, "other", out, "-10"),
    fundingBill(`${200 + i}`, "other", into, "11"),
  ]);
  const path = "/api/v3/account/funding-financial-records";
  const { changes } = await fetchFlows(unified, {
    [path]: [
      ...rows,
      fundingBill("1", "fait", "buy", "100"),
      fundingBill("2", "fait", "sell", "-9"),
    ],
  });
  expect(Object.keys(changes)).toHaveLength(rows.length + 2);
  expect(changes).toMatchObject({
    "bill:1": "100 USDT",
    "bill:2": "-9 USDT",
    "bill:100": "-10 USDT",
    "bill:200": "11 USDT",
  });
});

test("统一账户的奖励、利息、已统计的产品和别处已记的账单不记", async () => {
  const types = [
    "deposit withdraw inner_withdraw inner_transfer_recharge withdraw_transfer transfer_in transfer_out",
    "interest flexible_interest savings_flexible_subscribe savings_flexible_redeem savings_flexible_profit",
    "savings_fixed_subscribe savings_fixed_redeem pledge_deduct pledge_return loan_disburse loan_repay",
    "rebate_rewards airdrop_rewards activity_grant channel_invite_reward dividend convert_consume convert_gain",
    "buy sell deduction_handling_fee trace_profit_income trace_profit_expense robot_subscribe_expense",
    // 文档没有列出双币投资的结算类型，只记申购会永久少算一笔。
    "dual_invest_subscribe",
  ].flatMap((line) => line.split(" "));
  const { flows } = await fetchFlows(unified, {
    "/api/v3/account/funding-financial-records": [
      ...types.map((type, i) => fundingBill(`${i + 1}`, "other", type, "5")),
      fundingBill("900", "fait", "transfer_in", "5"),
    ],
  });
  expect(flows).toEqual([]);
});

test.each(ACCOUNTS)("$name：翻页取全，不漏也不重复", async ({ base, path }) => {
  const rows = Array.from({ length: 200 }, (_, i) =>
    wallet(`${1_000 + i}`, { cTime: String(T + i) }),
  );
  const deposits = `${path}/deposit-records`;
  const isUnified = base === unified;
  const transferPath = isUnified
    ? "/api/v3/account/sub-transfer-record"
    : "/api/v2/spot/account/sub-main-trans-record";
  const { flows, requests } = await fetchFlows(base, {
    [deposits]: rows,
    [transferPath]: Array.from({ length: 200 }, (_, i) =>
      transferRow(`${1_000 + i}`, "2002/spot", "1001/spot"),
    ),
  });
  expect(flows).toHaveLength(400);
  // 都正好两页。没有游标的接口要再查一次才知道没有了，有游标的看游标是否为空。
  expect(requests.filter((url) => url.pathname === deposits)).toHaveLength(3);
});

test("很久没有更新时，按接口允许的跨度分段查询", async () => {
  const range = { from: new Date(NOW - 200 * DAY), to };
  const early = String(NOW - 190 * DAY);
  const late = String(NOW - 10 * DAY);
  const both = (id: string) => [
    wallet(`1${id}`, { cTime: early, uTime: early }),
    wallet(`2${id}`, { cTime: late, uTime: late }),
  ];
  const ofClassic = await fetchFlows(
    classic,
    {
      "/api/v2/spot/wallet/deposit-records": both("1"),
      "/api/v2/tax/p2p-record": [
        p2pRow("1", "buy", { ts: early }),
        p2pRow("2", "buy", { ts: late }),
      ],
    },
    range,
  );
  expect(Object.keys(ofClassic.changes).toSorted()).toEqual([
    "deposit:11",
    "deposit:21",
    "p2p:1",
    "p2p:2",
  ]);
  // 统一账户的资金账单只有最近 90 天，更早的查不到，但不能因此失败。
  const ofUnified = await fetchFlows(
    unified,
    {
      "/api/v3/account/deposit-records": both("1"),
      "/api/v3/account/funding-financial-records": [
        { ...fundingBill("1", "fait", "buy", "5"), ts: early },
        { ...fundingBill("2", "fait", "buy", "5"), ts: late },
      ],
    },
    range,
  );
  expect(Object.keys(ofUnified.changes).toSorted()).toEqual(["bill:2", "deposit:11", "deposit:21"]);
});

test.each(
  Object.keys(LEDGERS).map((path) => ({
    path,
    base: path.startsWith("/api/v3/") ? unified : classic,
  })),
)("$path 失败时，出入金整体失败", async ({ path, base }) => {
  const { ctx } = serveLedgers(base, {});
  const broken = async (input: URL | RequestInfo, init?: RequestInit) =>
    new URL(input as URL).pathname === path
      ? Response.json(fail("40015").body, { status: 400 })
      : ctx.fetch(input, init);
  const result = bitget.fetchCashFlows!(createContext(credentials, broken as typeof fetch), {
    from,
    to,
  });
  await expect(result).rejects.toThrow("40015");
});

test("同一次更新里，key 的信息只查一次", async () => {
  const { ctx, requests } = serveLedgers(classic, {});
  await bitget.fetchPositions(ctx);
  await bitget.fetchCashFlows!(ctx, { from, to });
  const count = (path: string) => requests.filter((url) => url.pathname === path).length;
  expect(count("/api/v3/account/info")).toBe(1);
  expect(count("/api/v2/spot/account/info")).toBe(1);
});
