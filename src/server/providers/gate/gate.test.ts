import { describe, expect, test, vi } from "vite-plus/test";
import { TemporaryError } from "../errors";
import { createContext, describeProvider, replay, type Replies, summarize } from "../testing";
import { gate } from ".";
import { gateExchange } from "./client";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));

const credentials = { apiKey: "c5dcfbf1f3a7sample0123456789abcd", secretKey: "sample-secret-key" };
const API = "GET api.gateio.ws/api/v4";

const futuresAccount = (currency: string, total: string, unrealised_pnl: string, extra = {}) => ({
  user: 1666,
  currency,
  total,
  unrealised_pnl,
  available: "9669.091377934145",
  point: "0",
  bonus: "100",
  in_dual_mode: false,
  history: { dnw: "10000", pnl: "68.3685" },
  ...extra,
});
const side = (currency: string, available: string, borrowed = "0", interest = "0") => ({
  currency,
  available,
  locked: "0.5",
  borrowed,
  interest,
});
const page = <T>(list: T[]) => ({ code: 0, message: "", data: { list, total: list.length } });
const redemption = (pid: number, coin: string, amount: string, status = 3) => ({
  pid,
  coin,
  amount,
  type: 1,
  status,
  redeem_stamp: 0,
  createStamp: 1756105456,
  exchange_amount: "1.00000000",
  fee: "0.0000000000",
});
const orders = (...list: unknown[]) => ({
  page: 1,
  pageSize: 20,
  pageCount: 1,
  totalCount: list.length,
  list,
});
const staked = (pid: number, coin: string, amount: string, type: number) => ({
  pid,
  mortgage_coin: coin,
  mortgage_amount: amount,
  freeze_amount: "0.0000000000",
  type,
  status: 1,
  income_total: "0",
});
const loan = (status: string, order_type = "fixed") => ({
  order_id: `${order_type}-${status}`,
  order_type,
  status,
  borrow_currencies: [
    { currency: "GT", left_repay_principal: "10", left_repay_interest: "0.00002" },
  ],
  collateral_currencies: [
    { currency: "BTC", index_price: "112794.7", left_collateral: "9.4" },
    { currency: "USDT", index_price: "1", left_collateral: "30" },
  ],
});
const apiKeys = (...perms: [string, boolean][]) => [
  { key: "ffffffffffff*****", user_id: 10004, perms: [{ name: "spot", read_only: false }] },
  {
    state: 1,
    mode: 1,
    name: "test1",
    key: "c5dcfbf1f3a7*****",
    user_id: 10003,
    perms: perms.map(([name, read_only]) => ({ name, read_only })),
  },
];

/** 字段取自官方文档的示例，数值按需要改过。没有用到某种产品的，返回空列表。 */
const classic: Replies = {
  [`${API}/account/main_keys`]: apiKeys(["spot", true], ["account", true]),
  [`${API}/unified/unified_mode`]: { mode: "classic", settings: { usdt_futures: false } },
  [`${API}/wallet/total_balance`]: {
    details: {
      spot: { currency: "USDT", amount: "1000" },
      crossex: { currency: "USDT", amount: "4529.5", unrealised_pnl: "-925.75" },
      quant: { currency: "USDT", amount: "250.5" },
      meme_box: { currency: "USDT", amount: "8" },
      payment: { currency: "USDT", amount: "77" },
    },
    total: { currency: "USDT", amount: "5000", unrealised_pnl: "-20.5", borrowed: "300" },
  },
  [`${API}/spot/accounts`]: [
    { currency: "ETH", available: "968.8", locked: "0.2", update_id: 98 },
    { currency: "GTETH", available: "2", locked: "0", update_id: 98 },
    { currency: "GT2", available: "111.6", locked: "0", update_id: 98 },
    { currency: "POINT", available: "500", locked: "0", update_id: 98 },
    { currency: "DOGE", available: "0", locked: "0", update_id: 98 },
    { currency: "CAD", available: "7", locked: "0", update_id: 98 },
    { currency: "EUR", available: "50", locked: "0", update_id: 98 },
  ],
  [`${API}/spot/account_book`]: [],
  [`${API}/futures/usdt/accounts`]: futuresAccount("USDT", "9707.803567115145", "3371.248828"),
  [`${API}/futures/btc/accounts`]: futuresAccount("BTC", "1.5", "-0.25"),
  [`${API}/futures/usd1/accounts`]: {
    status: 400,
    body: { label: "USER_NOT_FOUND", message: "please transfer funds first" },
  },
  [`${API}/delivery/usdt/accounts`]: futuresAccount("USDT", "100", "-1"),
  [`${API}/options/accounts`]: {
    user: 666,
    currency: "USDT",
    margin_mode: 0,
    total: "1650.443022",
    position_value: "-40.1136",
    equity: "1610.329422",
    unrealised_pnl: "-0.7811",
  },
  [`${API}/margin/user/account`]: [
    {
      currency_pair: "BTC_USDT",
      account_type: "mmr",
      base: side("BTC", "0.047060413211", "0.047233", "0.000001"),
      quote: side("USDT", "1234"),
    },
  ],
  [`${API}/earn/uni/lends`]: [
    {
      currency: "BTC",
      current_amount: "20.999992",
      amount: "20.999992",
      lent_amount: "20",
      frozen_amount: "0.5",
      create_time: 1673247054000,
    },
  ],
  [`${API}/earn/fixed-term/user/lend`]: page([
    { id: 83402, asset: "USDT", principal: "44.12", interest: "0.83404931", status: 1 },
  ]),
  [`${API}/earn/dual/orders`]: [],
  // 查询期间，373 从持有变成了结算中。
  [`${API}/earn/dual/orders?status=HOLD`]: [
    { id: 373, invest_amount: "1.5", invest_currency: "SOL", status: "INIT" },
    { id: 374, invest_amount: "9", invest_currency: "SOL", status: "CANCELED" },
  ],
  [`${API}/earn/dual/orders?status=SETTLEMENT_PROCESSING`]: [
    { id: 373, invest_amount: "1.5", invest_currency: "SOL", status: "SETTLEMENT_PROCESSING" },
  ],
  [`${API}/earn/dual/stock/orders`]: [],
  [`${API}/earn/staking/assets`]: [
    staked(1, "GT", "111.6", 0),
    staked(33, "USDT,USDC,USD1", "60", 2),
    staked(11, "DOT", "12", 1),
  ],
  [`${API}/earn/staking/order_list`]: orders(
    redemption(7, "ETH", "3"),
    redemption(7, "ETH", "5", 1),
    redemption(11, "DOT", "4"),
  ),
  [`${API}/loan/multi_collateral/orders?order_type=current`]: [],
  [`${API}/loan/multi_collateral/orders?order_type=fixed`]: [loan("lent")],
};

const unifiedBalance = (equity: string, extra = {}) => ({
  available: "0",
  freeze: "0",
  borrowed: "0.075393666654",
  equity,
  total_liab: "0",
  iso_balance: "0",
  funding: "0",
  ...extra,
});
const unified: Replies = {
  ...classic,
  [`${API}/unified/unified_mode`]: { mode: "multi_currency", settings: { usdt_futures: true } },
  [`${API}/unified/accounts`]: {
    user_id: 10001,
    use_funding: true,
    balances: {
      ETH: unifiedBalance("-0.075393666654"),
      BTC: unifiedBalance("21.5", { funding: "20.999992" }),
      POINT: unifiedBalance("12016.1"),
      USDT: unifiedBalance("16.1", { iso_balance: "200" }),
    },
  },
  [`${API}/futures/usdt/accounts`]: futuresAccount("USDT", "9707", "30", { margin_mode: 1 }),
  [`${API}/futures/usdt/positions`]: [
    { contract: "BTC_USDT", leverage: "0", unrealised_pnl: "25", pos_margin_mode: "cross" },
    { contract: "ETH_USDT", leverage: "10", unrealised_pnl: "-5", pos_margin_mode: "isolated" },
  ],
  [`${API}/options/accounts`]: { user: 666, currency: "USDT", margin_mode: 1 },
};
delete unified[`${API}/spot/accounts`];

const shared = {
  credentials,
  // 状态码和内容是用假 key 请求真实接口得到的。
  credentialsRejected: {
    status: 401,
    body: { label: "INVALID_KEY", message: "Invalid key provided" },
  },
  rateLimited: {
    status: 429,
    body: { message: "Request Rate Limit Exceeded (003)", label: "TOO_MANY_REQUESTS" },
  },
};

describeProvider(
  { ...gate, name: "Gate 经典账户" },
  {
    ...shared,
    replies: classic,
    accountIds: ["10003"],
    expected: {
      "cash:EUR": "50",
      "crypto:BTC": "32.149818413211",
      "crypto:CAD": "7",
      "crypto:DOT": "12",
      "crypto:ETH": "972",
      "crypto:GT": "101.59998",
      "crypto:GTETH": "2",
      "crypto:SOL": "1.5",
      "crypto:USDT": "19959.251817115145",
    },
  },
);

describeProvider(
  { ...gate, name: "Gate 统一账户" },
  {
    ...shared,
    replies: unified,
    accountIds: ["10003"],
    expected: {
      "crypto:BTC": "32.649826413211",
      "crypto:DOT": "12",
      "crypto:ETH": "2.924606333346",
      "crypto:GT": "-10.00002",
      "crypto:SOL": "1.5",
      "crypto:USDT": "5480.97",
    },
  },
);

const fetchPositions = async (overrides: Replies = {}, base = classic) => {
  const { fetch, requests } = replay({ ...base, ...overrides });
  const snapshot = await gate.fetchPositions(createContext(credentials, fetch));
  return { ...snapshot, requests, totals: summarize(snapshot.positions) };
};

test("签名和官方文档的示例一致", () => {
  const url = new URL(
    "https://api.gateio.ws/api/v4/futures/orders?contract=BTC_USD&status=finished&limit=50",
  );
  const now = new Date(1541993715_000);
  expect(gateExchange.sign(url, now, { apiKey: "key", secretKey: "secret" })).toEqual({
    KEY: "key",
    SIGN: "55f84ea195d6fe57ce62464daaa7c3c02fa9d1dde954e4c898289c9a2407a3d6fb3faf24deff16790d726b66ac9f74526668b13bd01029199cc4fcc522418b8a",
    Timestamp: "1541993715",
  });
});

test("总资产估值加上未实现盈亏、减去借款；没有余额接口的账户单独成组", async () => {
  const { reportedTotal, positions } = await fetchPositions();
  expect(reportedTotal?.currency).toBe("USDT");
  expect(reportedTotal?.amount.toString()).toBe("4679.5");
  const groups = positions.flatMap((item) => (item.group ? [item.group.name] : []));
  expect(groups).toEqual(["跨所", "交易机器人", "Alpha"]);
});

test("跨所账户按净值计入，包含未实现盈亏", async () => {
  const { positions } = await fetchPositions();
  const crossex = positions.filter((item) => item.group?.key === "crossex");
  expect(summarize(crossex)).toEqual({ "crypto:USDT": "3603.75" });
});

test("金额为零的币和点卡不建立资产", async () => {
  const { positions } = await fetchPositions();
  const symbols = positions.map((item) => item.instrument.symbol);
  expect(symbols).not.toContain("DOGE");
  expect(symbols).not.toContain("POINT");
});

describe("统一账户和独立账户不重复计算", () => {
  test("统一账户不再查现货，经典账户不查统一账户", async () => {
    const paths = (requests: { url: URL }[]) => requests.map(({ url }) => url.pathname);
    expect(paths((await fetchPositions({}, unified)).requests)).not.toContain(
      "/api/v4/spot/accounts",
    );
    expect(paths((await fetchPositions()).requests)).not.toContain("/api/v4/unified/accounts");
  });

  test("没有开启余币宝作为保证金时，统一账户的权益不减余币宝", async () => {
    const account = unified[`${API}/unified/accounts`] as object;
    const { totals } = await fetchPositions(
      { [`${API}/unified/accounts`]: { ...account, use_funding: false } },
      unified,
    );
    expect(totals["crypto:BTC"]).toBe("53.649818413211");
  });

  test("合约账户标明 margin_mode 为 0 时，没有并入统一账户", async () => {
    const { totals } = await fetchPositions(
      {
        [`${API}/futures/usdt/accounts`]: futuresAccount("USDT", "9707", "30", { margin_mode: 0 }),
      },
      unified,
    );
    expect(totals["crypto:USDT"]).toBe("15222.97");
  });
});

test("没有开通合约账户不算失败，其他错误算", async () => {
  const reply = (label: string) => ({
    [`${API}/futures/btc/accounts`]: { status: 400, body: { label, message: "" } },
  });
  const { totals } = await fetchPositions(reply("USER_NOT_FOUND"));
  expect(totals["crypto:BTC"]).toBe("30.899818413211");
  await expect(fetchPositions(reply("SERVER_ERROR"))).rejects.toThrow("SERVER_ERROR");
});

test("质押借币按订单状态计入质押物和负债", async () => {
  const totals = async (status: string) => {
    const orders = [loan(status, "current")];
    const base = await fetchPositions({
      [`${API}/loan/multi_collateral/orders?order_type=fixed`]: [],
    });
    const result = await fetchPositions({
      [`${API}/loan/multi_collateral/orders?order_type=fixed`]: [],
      [`${API}/loan/multi_collateral/orders?order_type=current`]: orders,
    });
    return ["GT", "BTC"].map(
      (coin) => Number(result.totals[`crypto:${coin}`]) - Number(base.totals[`crypto:${coin}`]),
    );
  };
  const near = (values: number[]) => values.map((value) => Number(value.toFixed(5)));
  for (const status of ["lent", "repaying", "liquidating"]) {
    expect(near(await totals(status))).toEqual([-10.00002, 9.4]);
  }
  for (const status of ["collateral_deducted", "collateral_returning"]) {
    expect(near(await totals(status))).toEqual([0, 9.4]);
  }
  for (const status of ["initial", "finished", "closed_liquidated"]) {
    expect(near(await totals(status))).toEqual([0, 0]);
  }
  await expect(totals("something_new")).rejects.toThrow("格式和预期不同");
});

test("列表按页取全，平台每页给得比要求少也不会漏", async () => {
  const all = Array.from({ length: 45 }, (_, i) => ({ id: i, asset: "USDC", principal: "1" }));
  const { fetch } = replay(classic);
  const paged = async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input as URL);
    if (!url.pathname.endsWith("/fixed-term/user/lend")) return fetch(input, init);
    const start = (Number(url.searchParams.get("page")) - 1) * 20;
    const list = all.slice(start, start + 20);
    return Response.json({ code: 0, message: "", data: { list, total: all.length } });
  };
  const ctx = createContext(credentials, paged as typeof globalThis.fetch);
  expect(summarize((await gate.fetchPositions(ctx)).positions)["crypto:USDC"]).toBe("45");
});

test("定期理财出错时状态码也是 200，不能当成没有数据", async () => {
  const busy = { code: -1, message: "Service is busy. Please try again later.", data: null };
  await expect(fetchPositions({ [`${API}/earn/fixed-term/user/lend`]: busy })).rejects.toThrow(
    "Gate 返回错误 -1",
  );
});

test("提醒当前 key 多余的权限，只读的 key 和别的 key 不提醒", async () => {
  const warnings = async (reply: unknown) =>
    (await fetchPositions({ [`${API}/account/main_keys`]: reply })).warnings;
  expect(await warnings(apiKeys(["spot", true], ["wallet", true]))).toEqual([]);
  const writable = apiKeys(["spot", false], ["futures", false], ["wallet", false], ["earn", true]);
  const expected = ["这个 API key 带有交易和划转权限，建议换成只读的 key。"];
  expect(await warnings(writable)).toEqual(expected);
  // 官方 SDK 里返回的是一个对象。
  expect(await warnings(writable[1])).toEqual(expected);
  expect((await warnings(apiKeys(["withdrawal", false])))?.[0]).toContain("提币");
});

const forbidden = { status: 403, body: { label: "FORBIDDEN", message: "no permission" } };

test("没有勾选账户信息权限时仍能更新，其他权限缺少时说明是哪个接口", async () => {
  await expect(fetchPositions({ [`${API}/account/main_keys`]: forbidden })).resolves.toMatchObject({
    warnings: [],
  });
  await expect(fetchPositions({ [`${API}/earn/uni/lends`]: forbidden })).rejects.toThrow(
    "没有读取权限（/api/v4/earn/uni/lends）",
  );
});

test("地区限制和 IP 白名单给出说明，不算凭证失效", async () => {
  const blocked = fetchPositions({
    [`${API}/unified/unified_mode`]: { status: 403, body: "<HTML>Access Denied</HTML>" },
  });
  await expect(blocked).rejects.toThrow("地区");
  await expect(blocked).rejects.toBeInstanceOf(TemporaryError);
  const ip = { status: 403, body: { label: "IP_FORBIDDEN", message: "IP 203.0.113.7 forbidden" } };
  await expect(fetchPositions({ [`${API}/unified/unified_mode`]: ip })).rejects.toThrow(
    "203.0.113.7",
  );
});

test("本机时间不准时，用平台时间重新签名", async () => {
  const serverNow = Date.now() + 3_600_000;
  const { fetch } = replay({ ...classic, [`${API}/spot/time`]: { server_time: serverNow } });
  const strict = async (input: URL | RequestInfo, init?: RequestInit) => {
    const sent = new Headers(init?.headers).get("timestamp");
    if (sent && Math.abs(Number(sent) - serverNow / 1000) > 60) {
      const body = { label: "REQUEST_EXPIRED", message: "gap exceeds 60" };
      return Response.json(body, { status: 403 });
    }
    return fetch(input, init);
  };
  const { positions } = await gate.fetchPositions(
    createContext(credentials, strict as typeof globalThis.fetch),
  );
  expect(positions.length).toBeGreaterThan(0);
});

const from = new Date("2026-12-10T00:00:00Z");
const to = new Date("2026-12-24T00:00:00Z");
const T = from.getTime() + 3_600_000;
const MINUTE = 60_000;

type Row = { id: string; time: number; currency: string; change: string; code: string };
const row = (id: string, code: string, change: string, time = T, currency = "USDT"): Row => ({
  id,
  time,
  currency,
  change,
  code,
});
type ContractRow = { time: number; change: string; balance: string };

/** 按文档模拟流水接口：时间范围两端都包含，跨度不超过 30 天，页数有上限。 */
async function fetchFlows(
  book: Row[],
  options: {
    contracts?: Record<string, ContractRow[]>;
    replies?: Replies;
    range?: { from: Date; to: Date };
    pageSize?: number;
  } = {},
) {
  const { contracts = {}, replies = classic, range = { from, to }, pageSize = 1000 } = options;
  const bookRequests: URLSearchParams[] = [];
  const { fetch } = replay(replies);
  const fetchMock = async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input as URL);
    if (!url.pathname.endsWith("/account_book")) return fetch(input, init);
    const param = (name: string) => Number(url.searchParams.get(name));
    const inRange = (ms: number) =>
      Math.floor(ms / 1000) >= param("from") && Math.floor(ms / 1000) <= param("to");
    if (url.pathname === "/api/v4/spot/account_book") {
      bookRequests.push(url.searchParams);
      const invalid =
        param("to") - param("from") > 30 * 86_400 || param("limit") * (param("page") - 1) > 100_000;
      if (invalid) {
        return Response.json({ label: "INVALID_PARAM_VALUE", message: "" }, { status: 400 });
      }
      const start = (param("page") - 1) * pageSize;
      return Response.json(book.filter(({ time }) => inRange(time)).slice(start, start + pageSize));
    }
    expect(url.searchParams.get("type")).toBe("dnw");
    const path = url.pathname.slice("/api/v4/".length, -"/account_book".length);
    const rows = (contracts[path] ?? []).filter(({ time }) => inRange(time * 1000));
    return Response.json(rows.slice(param("offset"), param("offset") + param("limit")));
  };
  const ctx = createContext(credentials, fetchMock as typeof globalThis.fetch);
  const flows = await gate.fetchCashFlows!(ctx, range);
  return {
    bookRequests,
    flows: flows.map((flow) => [
      flow.externalId,
      flow.instrument.symbol,
      flow.amount.toString(),
      flow.occurredAt.getTime(),
    ]),
  };
}
const ids = (flows: unknown[][]) => flows.map(([id]) => id);

describe("出入金", () => {
  test("充值、提现、C2C、转给用户和子账户划转都记，金额和时刻取自流水", async () => {
    const { flows } = await fetchFlows([
      row("1", "110", "222.61", T + 123),
      row("2", "4", "-4.023000000000000001", T, "ETH"),
      row("3", "303", "-100"),
      row("4", "305", "50"),
      row("5", "1901", "-7"),
      row("6", "1908", "8"),
      row("7", "1401", "-9"),
      row("8", "330", "20", T, "EUR"),
      row("9", "100202", "-30"),
    ]);
    expect(flows).toEqual([
      ["spot:1", "USDT", "222.61", T + 123],
      ["spot:2", "ETH", "-4.023000000000000001", T],
      ["spot:3", "USDT", "-100", T],
      ["spot:4", "USDT", "50", T],
      ["spot:5", "USDT", "-7", T],
      ["spot:6", "USDT", "8", T],
      ["spot:7", "USDT", "-9", T],
      ["spot:8", "EUR", "20", T],
      ["spot:9", "USDT", "-30", T],
    ]);
  });

  test("交易、返佣、奖励、利息和自己账户之间的往来不记", async () => {
    const internal =
      "101 102 151 109 191 404 669 688 120102 601 602 662 686 1181 1701 640 645 170201 170204";
    const { flows } = await fetchFlows([
      ...internal.split(" ").map((code) => row(code, code, "5")),
      row("points", "110", "5", T, "POINT"),
    ]);
    expect(flows).toEqual([]);
  });

  test("取消的提现和退回相互抵消", async () => {
    const { flows } = await fetchFlows([row("1", "4", "-10"), row("2", "104", "10", T + 9_000)]);
    expect(flows.reduce((sum, [, , amount]) => sum + Number(amount), 0)).toBe(0);
  });

  test("只取时间范围内的，不包含开始那一刻", async () => {
    const { flows } = await fetchFlows([
      row("before", "110", "1", from.getTime() - 1),
      row("start", "110", "1", from.getTime()),
      row("first", "110", "1", from.getTime() + 1),
      row("last", "110", "1", to.getTime()),
    ]);
    expect(ids(flows)).toEqual(["spot:first", "spot:last"]);
  });

  test("跨度超过 30 天时分段查询，不漏也不重复", async () => {
    const range = { from: new Date(to.getTime() - 100 * 86_400_000), to };
    const rows = Array.from({ length: 100 * 24 }, (_, i) =>
      row(`${i}`, "110", "1", to.getTime() - i * 3_600_000),
    );
    const { flows, bookRequests } = await fetchFlows(rows, { range });
    expect(flows).toHaveLength(100 * 24);
    expect(new Set(ids(flows)).size).toBe(100 * 24);
    expect(new Set(bookRequests.map((query) => query.get("from"))).size).toBe(4);
  });

  test("一段时间的流水超过页数上限时，把时间对半分开", async () => {
    const rows = Array.from({ length: 150 }, (_, i) => row(`${i}`, "110", "1", T + i * MINUTE));
    const { flows, bookRequests } = await fetchFlows(rows, { pageSize: 1 });
    expect(new Set(ids(flows)).size).toBe(150);
    expect(flows).toHaveLength(150);
    expect(Math.max(...bookRequests.map((query) => Number(query.get("page"))))).toBe(101);
  });
});

describe("合约账户的划转", () => {
  const leg = (time: number, change: string, balance = "0"): ContractRow => ({
    time: time / 1000,
    change,
    balance,
  });

  test("和自己现货账户之间的划转不记，直接转进合约账户的要记", async () => {
    const { flows } = await fetchFlows(
      [row("1", "701", "-100", T), row("2", "1604", "40", T + 5_000)],
      {
        contracts: {
          "futures/usdt": [leg(T + 800, "100"), leg(T + MINUTE, "2000", "2100")],
          options: [leg(T + 4_000, "-40")],
          "futures/btc": [leg(T, "0.5")],
        },
      },
    );
    expect(flows).toEqual([
      [`futures/usdt:${T + MINUTE}:2000:2100`, "USDT", "2000", T + MINUTE],
      [`futures/btc:${T}:0.5:0`, "BTC", "0.5", T],
    ]);
  });

  test("配不成对时两边都记，相加仍然是零", async () => {
    const { flows } = await fetchFlows([row("1", "703", "-100", T)], {
      contracts: { "delivery/usdt": [leg(T + 10 * MINUTE, "100")] },
    });
    expect(flows).toHaveLength(2);
    expect(flows.reduce((sum, [, , amount]) => sum + Number(amount), 0)).toBe(0);
  });

  test("一对划转跨过开始时刻时不会只记一半", async () => {
    const { flows } = await fetchFlows([row("1", "701", "-100", from.getTime() - 500)], {
      contracts: { "futures/usdt": [leg(from.getTime() + 500, "100")] },
    });
    expect(flows).toEqual([]);
  });

  test("刚发生的划转等另一边的流水出来再判断", async () => {
    const late = to.getTime() - 1_000;
    expect((await fetchFlows([row("1", "701", "-100", late)])).flows).toEqual([]);
    const next = { from, to: new Date(to.getTime() + 3_600_000) };
    const settled = await fetchFlows([row("1", "701", "-100", late)], {
      contracts: { "futures/usdt": [leg(late + 2_000, "100")] },
      range: next,
    });
    expect(settled.flows).toEqual([]);
  });

  test("并入统一账户的合约不查流水，独立的仍然查", async () => {
    const { flows } = await fetchFlows([row("1", "701", "-100", T)], {
      replies: unified,
      contracts: { "futures/usdt": [leg(T + 5 * MINUTE, "7")], "futures/btc": [leg(T, "0.5")] },
    });
    expect(ids(flows)).toEqual([`futures/btc:${T}:0.5:0`]);
  });
});

test("含义不明的流水编码提醒用户，认识的不提醒", async () => {
  const at = new Date("2026-12-23T04:00:00Z").getTime();
  const book = [
    row("1", "110", "1", at),
    row("2", "101", "1", at),
    row("3", "701", "1", at),
    row("4", "2011", "-1", at),
    row("5", "2011", "-1", at),
    row("6", "999999", "0", at),
  ];
  const { warnings } = await fetchPositions({ [`${API}/spot/account_book?page=1`]: book });
  expect(warnings).toEqual([
    "最近 7 天有 2 笔编码为 2011 的现货流水，不确定是不是出入金，没有计入。",
  ]);
});
