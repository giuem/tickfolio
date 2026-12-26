import { createHash } from "node:crypto";
import { describe, expect, test, vi } from "vite-plus/test";
import { toDay } from "../calendar";
import { CredentialsError, RateLimitedError, TemporaryError } from "./errors";
import { longbridge } from "./longbridge";
import { createContext, describeProvider, replay, summarize, type Replies } from "./testing";
import type { HistoryDay, ProviderPosition } from "./types";

/** 补历史时每份结单之间要等一会儿，测试里不真的等。 */
vi.mock("node:timers/promises", () => ({
  setTimeout: async (_delay: number, _value: unknown, { signal }: { signal: AbortSignal }) =>
    signal.throwIfAborted(),
}));

const auth = longbridge.auth as Extract<typeof longbridge.auth, { type: "oauth" }>;
const credentials = {
  clientId: "client-1",
  accessToken: "access-token-1",
  refreshToken: "refresh-token-1",
  expiresAt: "2027-01-20T00:00:00.000Z",
};
const API = "openapi.longbridge.com";
const OPTION_QUOTES = `POST ${API}/v1/quote/options/quotes`;
const QUOTES = `POST ${API}/v1/quote/quotes`;

/** 响应照抄官方文档的示例，持仓补充了 A 股、BRK.B 和期权。 */
const account = {
  total_cash: "1759070010.72",
  max_finance_amount: "977582000",
  remaining_finance_amount: "0",
  risk_level: "1",
  margin_call: "2598051051.50",
  currency: "HKD",
  net_assets: "24145.90",
  init_margin: "1540.09",
  maintenance_margin: "1540.09",
  buy_power: "1759070.12",
  cash_infos: [
    {
      withdraw_cash: "97592.30",
      available_cash: "195902464.37",
      frozen_cash: "11579339.13",
      settling_cash: "207288537.81",
      currency: "HKD",
    },
    {
      withdraw_cash: "199893416.74",
      available_cash: "199893416.74",
      frozen_cash: "28723.76",
      settling_cash: "-276806.51",
      currency: "USD",
    },
  ],
  frozen_transaction_fees: [{ currency: "USD", frozen_transaction_fee: "6.51" }],
};
const stock = (symbol: string, quantity: string, currency: string) => ({
  symbol,
  symbol_name: symbol,
  currency,
  quantity,
  market: symbol.split(".").at(-1),
  available_quantity: "0",
  cost_price: "457.53",
  init_quantity: "214",
});
const fund = {
  symbol: "HK0000447943",
  symbol_name: "GAOTENG EMERGING MARKETS PLUS  LONG/SHORT FIXED INCOME ALPHA FUND",
  currency: "USD",
  holding_units: "5.000",
  current_net_asset_value: "12.5",
  cost_net_asset_value: "0.00",
  net_asset_value_day: "1649865600",
};
const ok = (data: unknown) => ({ code: 0, message: "success", data });
const holdings = (stocks: unknown[], funds: unknown[]) => ({
  [`GET ${API}/v1/asset/account`]: ok({ list: [account] }),
  [`GET ${API}/v1/asset/stock`]: ok({ list: [{ account_channel: "lb", stock_info: stocks }] }),
  [`GET ${API}/v1/asset/fund`]: ok({ list: [{ account_channel: "lb", fund_info: funds }] }),
});
const optionQuote = (symbol: string, multiplier: string) => ({
  symbol,
  last_done: "101.250",
  prev_close: "97.900",
  timestamp: "1796677200",
  option_extend: { contract_multiplier: multiplier, contract_type: "A", direction: "C" },
});

const replies: Replies = {
  ...holdings(
    [
      stock("700.HK", "650", "HKD"),
      stock("5.HK", "2400", "HKD"),
      stock("BRK.B.US", "10", "USD"),
      stock("600519.SH", "100", "CNY"),
      stock("000001.SZ", "200", "CNH"),
      stock("AAPL261218C250000.US", "-2", "USD"),
      stock("D05.SG", "300", "SGD"),
    ],
    [fund],
  ),
  [OPTION_QUOTES]: ok({
    secu_quote: [optionQuote("AAPL261218C250000.US", "100")],
  }),
  [QUOTES]: ok({
    secu_quote: [{ symbol: "D05.SG", last_done: "55.10" }],
  }),
};

const load = async (from: Replies) => {
  const { fetch, requests } = replay(from);
  const snapshot = await longbridge.fetchPositions(createContext(credentials, fetch));
  const find = (symbol: string) =>
    snapshot.positions.find((item) => item.instrument.symbol === symbol) as Extract<
      ProviderPosition,
      { quantity: unknown }
    >;
  return { ...snapshot, requests, find };
};

describeProvider(longbridge, {
  credentials,
  replies,
  accountIds: [],
  expected: {
    "cash:HKD": "207481803.5",
    "cash:USD": "199922140.5",
    "stock:00700": "650",
    "stock:00005": "2400",
    "stock:BRK.B": "10",
    "stock:600519": "100",
    "stock:000001": "200",
    "stock:D05": "300",
    "option:AAPL261218C00250000": "-200",
    "fund:HK0000447943": "5",
  },
  // 用假令牌请求真实接口得到的响应。
  credentialsRejected: {
    status: 401,
    body: { code: 401102, message: "token verification failed", data: null },
  },
  rateLimited: { status: 429, body: { code: 429002, message: "api request is limited" } },
  optionalRequests: [OPTION_QUOTES, QUOTES],
});

test.each([
  ["用户编号", { mid: 3162, sub: "access_token" }, ["3162"]],
  ["模拟账户和真实账户分开", { mid: "3162", ac: "lb_papertrading" }, ["3162/lb_papertrading"]],
  ["旧的令牌", { sub: `{"member_id":"42","account_channel":"lb_sg"}` }, ["42/lb_sg"]],
  ["没有用户编号", { mid: 0, sub: `{"account_id":"99"}` }, []],
])("从令牌里读账户编号：%s", async (_, claims, expected) => {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const { fetch } = replay(replies);
  const ctx = createContext({ ...credentials, accessToken: `e30.${payload}.sign` }, fetch);
  expect((await longbridge.fetchPositions(ctx)).accountIds).toEqual(expected);
});

test("现金的口径能还原平台给出的现金总额", async () => {
  const { find } = await load(replies);
  // 0.12885 是示例当时 1 港元兑美元的汇率。
  const total = find("HKD").quantity.plus(find("USD").quantity.div("0.12885"));
  expect(total.toFixed(2)).toBe(account.total_cash);
});

test("融资欠款是负数，离岸人民币记为人民币", async () => {
  const cash = (currency: string, available_cash: string) => ({
    currency,
    available_cash,
    frozen_cash: "332.19",
  });
  const { positions } = await load({
    ...holdings([], []),
    [`GET ${API}/v1/asset/account`]: ok({
      list: [{ ...account, cash_infos: [cash("USD", "-38665.68"), cash("CNH", "0")] }],
    }),
  });
  expect(positions).toMatchObject([
    { instrument: { kind: "cash", symbol: "USD", name: "美元现金", currency: "USD" } },
    { instrument: { kind: "cash", symbol: "CNY", name: "人民币现金", currency: "CNY" } },
  ]);
  expect(positions.map((item) => "quantity" in item && item.quantity.toString())).toEqual([
    "-38333.49",
    "332.19",
  ]);
});

test("只有没有行情源的资产带价格，并给出平台总资产", async () => {
  const { find, reportedTotal, requests } = await load(replies);
  expect(find("AAPL261218C00250000").price?.toString()).toBe("101.25");
  expect(find("AAPL261218C00250000").instrument).toMatchObject({ kind: "option", market: "US" });
  expect(find("D05").price?.toString()).toBe("55.1");
  expect(find("D05").instrument.market).toBe("SG");
  expect(find("HK0000447943").price?.toString()).toBe("12.5");
  expect(find("HK0000447943").instrument.market).toBe("LONGBRIDGE");
  expect(find("00700").price).toBeUndefined();
  expect(find("000001").instrument).toMatchObject({ market: "CN", currency: "CNY" });
  expect(reportedTotal?.amount.toString()).toBe("24145.9");
  expect(reportedTotal?.currency).toBe("HKD");
  // 不指定币种时会按币种返回多条重复的资产。
  expect(requests[0]!.url.search).toBe("?currency=USD");
});

test("带上平台给出的成本价，没有给出的和期权不带", async () => {
  const { cost_price: _, ...withoutCost } = stock("NOK.US", "1", "USD");
  const { find } = await load({
    ...replies,
    ...holdings(
      [
        stock("700.HK", "650", "HKD"),
        withoutCost,
        { ...stock("5.HK", "1", "HKD"), cost_price: "" },
        stock("AAPL261218C250000.US", "-2", "USD"),
      ],
      [{ ...fund, cost_net_asset_value: "11.8" }],
    ),
  });
  const costs = ["00700", "NOK", "00005", "AAPL261218C00250000", "HK0000447943"].map((symbol) =>
    find(symbol).unitCost?.toString(),
  );
  expect(costs).toEqual(["457.53", undefined, undefined, undefined, "11.8"]);
});

test("没有期权行情权限时仍然更新数量，并提醒用户", async () => {
  // 没有真实账户，不知道这个错误对应的状态码，两种都要能处理。
  for (const status of [200, 500]) {
    const { find, warnings } = await load({
      ...replies,
      [OPTION_QUOTES]: { status, body: { code: 301604, message: "no quote access" } },
    });
    expect(find("AAPL261218C00250000").quantity.toString()).toBe("-200");
    expect(find("AAPL261218C00250000").price).toBeUndefined();
    expect(warnings).toEqual([
      "没有取到 AAPL261218C00250000 的最新价格，可能是没有在长桥开通期权行情。",
    ]);
  }
});

test("拆股后的特殊合约按实际乘数计算", async () => {
  const { find } = await load({
    ...holdings([stock("TSLA1261218C250000.US", "1", "USD")], []),
    [OPTION_QUOTES]: ok({
      secu_quote: [optionQuote("TSLA1261218C250000.US", "150")],
    }),
  });
  expect(find("TSLA1261218C00250000").quantity.toString()).toBe("150");
});

test("基金净值为 0 时不当作价格，兼容另一种代码写法", async () => {
  const { symbol: _, ...rest } = fund;
  const { find } = await load(
    holdings([], [{ ...rest, counter_id: "UT/FD/HK0000447943", current_net_asset_value: "0" }]),
  );
  expect(find("HK0000447943").quantity.toString()).toBe("5");
  expect(find("HK0000447943").price).toBeUndefined();
});

test("空账户没有持仓，返回多个账户时报错", async () => {
  const nothing = { ...fund, holding_units: "" };
  const empty = {
    [`GET ${API}/v1/asset/account`]: ok({
      list: [{ ...account, net_assets: "", cash_infos: null }],
    }),
    [`GET ${API}/v1/asset/stock`]: ok({ list: [] }),
    [`GET ${API}/v1/asset/fund`]: ok({ list: [{ fund_info: null }, { fund_info: [nothing] }] }),
  };
  const { positions, reportedTotal } = await load(empty);
  expect(positions.map((item) => "quantity" in item && item.quantity.toString())).toEqual(["0"]);
  expect(reportedTotal).toBeUndefined();
  await expect(
    load({ ...empty, [`GET ${API}/v1/asset/account`]: ok({ list: [account, account] }) }),
  ).rejects.toBeInstanceOf(TemporaryError);
});

test("没有授予读取权限时提示重新连接", async () => {
  await expect(
    load({
      ...replies,
      [`GET ${API}/v1/asset/account`]: {
        status: 403,
        body: { code: 403308, message: "Target API's scope is not in authorized scopes" },
      },
    }),
  ).rejects.toBeInstanceOf(CredentialsError);
});

const flowRow = (name: string, balance: string, business_time = 1796688000) => ({
  transaction_flow_name: name,
  // 官方说明 direction 不可靠，所以这里固定写成流出。
  direction: 1,
  business_type: 1,
  balance,
  currency: "HKD",
  business_time: String(business_time),
  symbol: "",
  description: "",
});

/** 和真实接口一样，不理会 page 和 size，每次都返回这段时间里的记录，最多 1 万条。 */
function createCashFlowServer(rows: ReturnType<typeof flowRow>[]) {
  const requests: { url: URL; init: RequestInit }[] = [];
  const fetchMock = async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const url = new URL(input as string);
    requests.push({ url, init });
    // 原来的代码会一直翻页，不加限制的话测试不会结束。
    if (requests.length > 20) throw new Error("请求次数过多");
    const [from, to] = ["start_time", "end_time"].map((name) => Number(url.searchParams.get(name)));
    const found = rows.filter((row) => {
      const time = Number(row.business_time);
      return time >= from! && time <= to!;
    });
    return Response.json(ok({ list: found.slice(0, 10_000) }));
  };
  const load = (from: string, to: string) =>
    longbridge.fetchCashFlows!(createContext(credentials, fetchMock as typeof fetch), {
      from: new Date(from),
      to: new Date(to),
    });
  return { load, requests };
}

test("只有入金和出金算出入金，重复的记录能区分", async () => {
  const others = [
    "BuyContract-Stocks",
    "Dividend",
    "Fee",
    "Credit Interest",
    "Currency Conversion",
    "Withholding Tax",
    "Withdrawal Fee",
    "Deposit Interest",
    "Placement",
  ];
  const { load, requests } = createCashFlowServer([
    ...others.map((name) => flowRow(name, "10")),
    flowRow("Cash Deposit", "1700.00"),
    flowRow("Cash Deposit", "1700.00"),
    flowRow("Cash Withdrawal", "-250.50", 1796601600),
    flowRow("Cancel Withdrawal", "250.50", 1796605200),
    flowRow("存入资金", "8", 1796601600),
  ]);
  const flows = await load("2026-12-01T00:00:00.500Z", "2026-12-24T04:00:00.500Z");
  expect(flows.map((flow) => [flow.externalId, flow.amount.toString()])).toEqual([
    ["1796688000/HKD/1700/0", "1700"],
    ["1796688000/HKD/1700/1", "1700"],
    ["1796601600/HKD/-250.5/0", "-250.5"],
    ["1796605200/HKD/250.5/0", "250.5"],
    ["1796601600/HKD/8/0", "8"],
  ]);
  expect(flows[0]).toMatchObject({
    occurredAt: new Date("2026-12-08T00:00:00Z"),
    instrument: { kind: "cash", symbol: "HKD", name: "港元现金", currency: "HKD" },
  });
  expect(requests).toHaveLength(1);
  expect(Object.fromEntries(requests[0]!.url.searchParams)).toMatchObject({
    start_time: "1796083201",
    end_time: "1798084800",
  });
  expect(new Headers(requests[0]!.init.headers).get("accept-language")).toBe("en");
});

test("按真实流水的写法分出分红、税、利息和手续费，买卖和换汇不算", async () => {
  const row = (name: string, balance: string, description = "") => ({
    ...flowRow(name, balance),
    currency: "USD",
    description,
  });
  const { fetch } = replay({
    [`GET ${API}/v1/asset/cashflow`]: ok({
      list: [
        row("Cash Dividend", "3.2", "VOO(US9229083632) Cash Dividend USD 1.6 per Share"),
        // 2024-10 起多数分红换成了这种写法。
        row("Cash Dividend", "10.03", "NVDA.US Cash Dividend: 0.25 USD per Share , Held:40.1234"),
        row("Cash Dividend", "7", "BRK.B.US Cash Dividend: 1 USD per Share , Held:7"),
        // 预扣税的名称是费用，只有说明里写着税。
        row("CO Other FEE", "-0.96", "Withholding Tax/Dividend Fee"),
        {
          ...flowRow("Cash Dividend", "45"),
          description: "700(KYG875721634) Cash Dividend HKD 4.5 per Share",
        },
        row("ADR Fee", "-0.03", "ADR Fee BABA.US Alibaba"),
        row("Stock Trade Fee", "-1.25", "VOO"),
        row("Stock Sell Commission", "-0.99", "TSM"),
        row("Option Purchase Fee", "-1.5"),
        row("Margin Interest", "-2.5"),
        ...[
          "Buy Contract-Stocks",
          "Sell Contract - Unit Trust",
          "Option Sell Transaction",
          "Currency Conversion (Credit)",
          "Placement",
          "Redemption",
          "Promotion Adjustment Credit",
          "Deposit Cash",
        ].map((name) => row(name, "100")),
      ],
    }),
  });
  const items = await longbridge.fetchIncomes!(createContext(credentials, fetch), {
    from: new Date("2026-12-01T00:00:00Z"),
    to: new Date("2026-12-24T04:00:00Z"),
  });
  expect(items!.map((item) => [item.kind, item.amount.toString(), item.currency])).toEqual([
    ["dividend", "3.2", "USD"],
    ["dividend", "10.03", "USD"],
    ["dividend", "7", "USD"],
    ["tax", "-0.96", "USD"],
    ["dividend", "45", "HKD"],
    ["fee", "-0.03", "USD"],
    ["fee", "-1.25", "USD"],
    ["fee", "-0.99", "USD"],
    ["fee", "-1.5", "USD"],
    ["interest", "-2.5", "USD"],
  ]);
  const payers = items!.flatMap(({ instrument }) => instrument ?? []);
  expect(payers).toEqual([
    { kind: "stock", market: "US", symbol: "VOO" },
    { kind: "stock", market: "US", symbol: "NVDA" },
    { kind: "stock", market: "US", symbol: "BRK.B" },
    { kind: "stock", market: "HK", symbol: "00700" },
  ]);
});

test.each([50, 51, 1532])("接口不分页，有 %i 条流水时也只取一次，不会重复", async (count) => {
  const rows = Array.from({ length: count }, (_, i) =>
    flowRow("Deposit Cash", "100", 1796688000 - i),
  );
  const { load, requests } = createCashFlowServer(rows);
  expect(await load("2026-12-01T00:00:00Z", "2026-12-24T04:00:00Z")).toHaveLength(count);
  expect(requests).toHaveLength(1);
});

test("流水超过一次的上限时，分段取完，不重复也不遗漏", async () => {
  const rows = Array.from({ length: 12_000 }, (_, i) =>
    flowRow("Deposit Cash", "100", 1798084800 - i * 160),
  );
  const { load, requests } = createCashFlowServer(rows);
  const flows = await load("2026-12-01T00:00:00Z", "2026-12-24T04:00:00Z");
  expect(flows.map((flow) => flow.externalId)).toEqual(
    rows.map((row) => `${row.business_time}/HKD/100/0`),
  );
  expect(requests).toHaveLength(3);
});

test("同一秒的流水超过上限时报错，不返回部分结果", async () => {
  const rows = Array.from({ length: 10_000 }, () => flowRow("Deposit Cash", "1", 1796688000));
  const { load } = createCashFlowServer(rows);
  await expect(load("2026-12-08T00:00:00Z", "2026-12-08T00:00:00Z")).rejects.toThrow(
    "没有返回完整的资金流水",
  );
});

describe("用日结单补历史", () => {
  type Holding = [id: string, type: string, begin: string, end: string, price: string];

  /** 字段照抄真实的结单，只保留用到的。美元兑港元固定为 7.8。 */
  function statementOf(usd: [begin: string, end: string], holdings: Holding[], total?: string) {
    const rows = holdings.map(
      ([CounterId, EquityTypeCode, BeginQuantity, LedgerQuantity, price]) => {
        const Multiplier = EquityTypeCode === "OP" ? "100" : "1";
        return {
          CounterId,
          EquityTypeCode,
          NameZh: `名称 ${CounterId}`,
          NameEn: "",
          CurrencyCode: CounterId.includes("/HK/") ? "HKD" : "USD",
          BeginQuantity,
          LedgerQuantity,
          Multiplier,
          ClosePrice: price,
          MarketValue: String(Number(LedgerQuantity) * Number(price) * Number(Multiplier)),
        };
      },
    );
    const worth = rows.reduce(
      (sum, row) => sum + Number(row.MarketValue) * (row.CurrencyCode === "USD" ? 7.8 : 1),
      Number(usd[1]) * 7.8,
    );
    return {
      Asset: { Currency: "HKD", Total: total ?? worth.toFixed(2) },
      AccountBalanceSum: {
        AccountBalances: [
          { CurrencyCode: "USD", BeginAmount: usd[0], LedgerAmount: usd[1], Rate: "7.8" },
        ],
      },
      EquityHoldingSums: [{ EquityHoldings: rows }],
      // 较早的结单用 null 表示没有内容。
      BondEquityHoldingSums: null,
    };
  }

  type Statements = Record<string, ReturnType<typeof statementOf> | "pdf">;

  async function read(
    statements: Statements,
    { since, before, rows = [] }: { since: string; before: string; rows?: unknown[] },
  ) {
    const headers: Headers[] = [];
    const fetchMock = async (input: URL | RequestInfo, init: RequestInit = {}) => {
      const url = new URL(input as string);
      if (url.host === "files.example.com") {
        headers.push(new Headers(init.headers));
        return Response.json(statements[url.pathname.slice(1)]);
      }
      if (url.pathname === "/v1/asset/cashflow") return Response.json(ok({ list: rows }));
      if (url.pathname === "/v1/statement/download") {
        return Response.json(
          ok({ url: `https://files.example.com/${url.searchParams.get("file_key")}` }),
        );
      }
      const start = url.searchParams.get("start_date")!;
      const items = Object.entries(statements)
        .map(([day, content]) => ({
          dt: Number(day.replaceAll("-", "")),
          file_key: content === "pdf" ? "" : day,
        }))
        .filter(({ dt }) => dt >= Number(start));
      // 一次只给两条，检查有没有取完。
      return Response.json(ok({ list: items.slice(0, 2) }));
    };
    const found: HistoryDay[] = [];
    const ctx = createContext(credentials, fetchMock as typeof fetch);
    const run = async () => {
      for await (const day of longbridge.history!.fetch(ctx, { since, before: new Date(before) })) {
        found.push(day);
      }
    };
    const error = await run().catch((cause: unknown) => cause as Error);
    const earliest = await longbridge.history!.earliest(ctx, new Date(before));
    return { found, error, headers, earliest, days: found.map(({ takenAt }) => toDay(takenAt)) };
  }

  const AAPL = "ST/US/AAPL";
  // 12 月 17 日是周四。
  const statements: Statements = {
    "2026-12-11": "pdf",
    "2026-12-14": statementOf(["0", "1000"], [[AAPL, "ST", "0", "5", "200"]]),
    "2026-12-17": statementOf(["1000", "600"], [[AAPL, "ST", "5", "7", "210"]]),
    "2026-12-22": statementOf(["600", "900"], [[AAPL, "ST", "7", "7", "220"]]),
  };
  const before = "2026-12-23T15:30:00Z";

  test("每个工作日一份，没有结单的日子沿用前一份，补到能读取的最早一天", async () => {
    const { found, error, days, headers } = await read(statements, { since: "2026-01-01", before });
    expect(error).toBeUndefined();
    expect(days).toEqual([
      "2026-12-22",
      "2026-12-21",
      "2026-12-18",
      "2026-12-17",
      "2026-12-16",
      "2026-12-15",
      "2026-12-14",
    ]);
    expect(found.map(({ positions }) => summarize(positions)["stock:AAPL"])).toEqual([
      "7",
      "7",
      "7",
      "7",
      "5",
      "5",
      "5",
    ]);
    expect(found[0]!.takenAt).toEqual(new Date("2026-12-22T09:00:00Z"));
    // 结单文件在别的域名，不能带上令牌。
    expect(headers).toHaveLength(3);
    for (const sent of headers) expect(sent.get("authorization")).toBeNull();
  });

  test("只补中间缺的一天时，用更早的结单得出当天的持仓", async () => {
    const { found, days } = await read(statements, {
      since: "2026-12-16",
      before: "2026-12-17T09:00:00Z",
    });
    expect(days).toEqual(["2026-12-16"]);
    expect(summarize(found[0]!.positions)).toEqual({ "cash:USD": "1000", "stock:AAPL": "5" });
  });

  test("充提以 17 点分界，每笔正好归到一天", async () => {
    const at = (time: string) => Date.parse(time) / 1000;
    const { found } = await read(statements, {
      since: "2026-12-14",
      before,
      rows: [
        flowRow("Deposit Cash", "5", at("2026-12-23T03:00:00Z")),
        flowRow("Cash Withdrawal", "-4", at("2026-12-17T09:00:01Z")),
        flowRow("Deposit Cash", "3", at("2026-12-17T09:00:00Z")),
        flowRow("Cash Dividend", "2", at("2026-12-16T03:00:00Z")),
        flowRow("Deposit Cash", "1", at("2026-12-14T03:00:00Z")),
      ],
    });
    const flows = found.flatMap(({ takenAt, cashFlows }) =>
      cashFlows.map(({ amount }) => [toDay(takenAt), amount.toString()]),
    );
    // 最早一天的入金已经在当天的持仓里。
    expect(flows).toEqual([
      ["2026-12-22", "5"],
      ["2026-12-17", "-4"],
      ["2026-12-16", "3"],
    ]);
  });

  test("期权乘以合约乘数，货币基金算成现金，只有当天的结单带单价", async () => {
    const holdings: Holding[] = [
      ["OP/US/AAPL261218C250000", "OP", "0", "-2", "1.5"],
      ["ETF/HK/3121", "ST", "0", "100", "5"],
      ["ST/US/BRK.B", "ST", "0", "1", "500"],
      ["UT/FD/HK0000478872", "MMF", "0", "10", "12"],
      ["UT/FD/HK0000447943", "FD", "0", "5", "12.5"],
    ];
    const { found } = await read(
      { "2026-12-21": statementOf(["0", "1000"], holdings) },
      { since: "2026-12-01", before },
    );
    expect(found).toHaveLength(2);
    for (const { positions } of found) {
      expect(summarize(positions)).toEqual({
        "cash:USD": "1120",
        "option:AAPL261218C00250000": "-200",
        "stock:03121": "100",
        "stock:BRK.B": "1",
        "fund:HK0000447943": "5",
      });
    }
    const pricesOf = ({ positions }: HistoryDay) =>
      positions.flatMap((item) => ("price" in item && item.price ? [item.price.toString()] : []));
    expect(found.map(pricesOf)).toEqual([[], ["1.5", "12.5"]]);
  });

  test("申购新股时扣走的钱仍然算资产，中签后不再加", async () => {
    const at = (time: string) => Date.parse(time) / 1000;
    const { found } = await read(statements, {
      since: "2026-12-14",
      before,
      rows: [
        flowRow("IPO Allotted Amount(Dr)", "-10", at("2026-12-17T10:13:00Z")),
        flowRow("IPO Subscription Amount(Cr)", "1000", at("2026-12-17T10:13:00Z")),
        flowRow("IPO Financing Amount(DR)", "-900", at("2026-12-17T10:13:00Z")),
        flowRow("IPO Handling Fee", "-1", at("2026-12-15T04:00:00Z")),
        flowRow("IPO Financing Amount(CR)", "900", at("2026-12-15T04:00:00Z")),
        flowRow("IPO Subscription Amount(Dr)", "-1000", at("2026-12-15T04:00:00Z")),
      ],
    });
    const locked = found.map(({ takenAt, positions }) => [
      toDay(takenAt),
      summarize(positions)["cash:HKD"] ?? "0",
    ]);
    expect(locked).toEqual([
      ["2026-12-22", "0"],
      ["2026-12-21", "0"],
      ["2026-12-18", "0"],
      ["2026-12-17", "100"],
      ["2026-12-16", "100"],
      ["2026-12-15", "100"],
      ["2026-12-14", "0"],
    ]);
  });

  test.each([
    [
      "前后接不上",
      { ...statements, "2026-12-17": statementOf(["999", "600"], [[AAPL, "ST", "5", "7", "210"]]) },
      "2026-12-14 和 2026-12-17 的日结单接不上",
      ["2026-12-22", "2026-12-21", "2026-12-18", "2026-12-17"],
    ],
    [
      "中间的结单还不能下载",
      { ...statements, "2026-12-17": "pdf" as const },
      "2026-12-17 的日结单还不能下载",
      // 之后两天沿用的就是这份结单，所以也不能给出。
      ["2026-12-22"],
    ],
    [
      "总资产对不上",
      {
        ...statements,
        "2026-12-17": statementOf(["1000", "600"], [[AAPL, "ST", "5", "7", "210"]], "1"),
      },
      "各项资产加起来和总资产不一致",
      ["2026-12-22"],
    ],
    [
      "有不认识的资产",
      { "2026-12-22": statementOf(["0", "0"], [["XX/US/ABC", "XX", "0", "1", "1"]]) },
      "无法识别长桥日结单里的 XX/US/ABC",
      [],
    ],
  ])("%s时停下，不给出可能有错的日子", async (_, broken, message, expected) => {
    const { error, days } = await read(broken as Statements, { since: "2026-12-14", before });
    expect(error).toBeInstanceOf(TemporaryError);
    expect(error!.message).toContain(message);
    expect(days).toEqual(expected);
  });

  test("最早能补到第一份可以读取的结单", async () => {
    const options = { since: "2026-12-22", before };
    expect((await read(statements, options)).earliest).toBe("2026-12-14");
    expect((await read({ "2026-12-11": "pdf" }, options)).earliest).toBeUndefined();
  });

  test("没有可以读取的结单时正常结束", async () => {
    expect(await read({ "2026-12-11": "pdf" }, { since: "2026-01-01", before })).toMatchObject({
      found: [],
      error: undefined,
    });
  });
});

const TOKEN = `POST ${API}/oauth2/token`;
const token = {
  access_token: "access-token-2",
  refresh_token: "refresh-token-2",
  expires_in: 1209600,
  token_type: "Bearer",
};

test("授权地址只申请读取权限，换取令牌时带上 PKCE verifier", async () => {
  const { fetch, requests } = replay({
    [`POST ${API}/oauth2/register`]: { status: 201, body: { client_id: "client-9" } },
    [TOKEN]: token,
  });
  const redirectUri = "https://portfolio.example.com/oauth/callback";
  const { url, pending } = await auth.authorize({ redirectUri, state: "state-1", fetch });
  const params = Object.fromEntries(new URL(url).searchParams);
  expect(params).toMatchObject({
    client_id: "client-9",
    redirect_uri: redirectUri,
    scope: "6",
    state: "state-1",
    code_challenge_method: "S256",
  });
  expect(url).not.toContain(pending.verifier);
  expect(JSON.parse(requests[0]!.init.body as string).redirect_uris).toEqual([redirectUri]);

  const issued = await auth.exchange({ code: "code-1", redirectUri, pending, fetch });
  const form = Object.fromEntries(requests[1]!.init.body as URLSearchParams);
  expect(form).toMatchObject({ code: "code-1", client_id: "client-9", redirect_uri: redirectUri });
  expect(createHash("sha256").update(form.code_verifier!).digest("base64url")).toBe(
    params.code_challenge,
  );
  expect(issued).toMatchObject({ clientId: "client-9", refreshToken: "refresh-token-2" });
  const days = (Date.parse(issued.expiresAt) - Date.now()) / 86_400_000;
  expect(Math.round(days)).toBe(14);
});

test("到期前几天就刷新，没有给新的 refresh token 时沿用原来的", async () => {
  const at = (text: string) => auth.needsRefresh(credentials, new Date(text));
  expect(at("2027-01-16T00:00:00Z")).toBe(false);
  expect(at("2027-01-18T00:00:00Z")).toBe(true);
  const { refresh_token: _, ...withoutRefresh } = token;
  for (const [reply, expected] of [
    [token, "refresh-token-2"],
    [withoutRefresh, "refresh-token-1"],
  ] as const) {
    const refreshed = await auth.refresh(credentials, { fetch: replay({ [TOKEN]: reply }).fetch });
    expect(refreshed).toMatchObject({ clientId: "client-1", refreshToken: expected });
  }
});

test("刷新失败时，只有授权真的失效才要求重新连接", async () => {
  const refresh = (reply?: unknown) =>
    auth
      .refresh(credentials, { fetch: replay(reply ? { [TOKEN]: reply } : {}).fetch })
      .catch((error: unknown) => error);
  // 用假的 refresh token 请求真实接口得到的响应。
  const invalid = { error: "invalid_grant", error_description: "invalid refresh token" };
  expect(await refresh({ status: 400, body: invalid })).toBeInstanceOf(CredentialsError);
  expect(await refresh()).toBeInstanceOf(TemporaryError);
  expect(await refresh({ status: 503, body: "" })).toBeInstanceOf(TemporaryError);
  expect(await refresh({ status: 200, body: "<html>" })).toBeInstanceOf(TemporaryError);
  expect(await refresh({ status: 400, body: { error: "server_error" } })).toBeInstanceOf(
    TemporaryError,
  );
  expect(await refresh({ status: 429, body: "" })).toBeInstanceOf(RateLimitedError);
});
