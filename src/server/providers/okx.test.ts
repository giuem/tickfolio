import { expect, test, vi } from "vite-plus/test";
import { Decimal } from "../decimal";
import { okx, okxExchange } from "./okx";
import { createContext, describeProvider, replay, type Replies } from "./testing";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));

const credentials = {
  apiKey: "11111111-2222-4333-8444-555555555555",
  secretKey: "22582BD0CFF14C41EDBF1AB98506286D",
  passphrase: "sample-passphrase",
};
const HOST = "openapi.okx.com";
const ok = (...data: unknown[]) => ({ code: "0", msg: "", data });
const EARN = `GET ${HOST}/api/v5/finance`;

/** 字段取自官方文档的示例，补上了负债、包装币和法币。 */
const replies: Replies = {
  [`GET ${HOST}/api/v5/account/config`]: ok({
    acctLv: "2",
    ip: "",
    label: "v5 test",
    perm: "read_only,withdraw,trade",
    uid: "44705892343619584",
  }),
  [`GET ${HOST}/api/v5/asset/asset-valuation`]: ok({
    details: { classic: "124.6", earn: "1122.73", funding: "0.09", trading: "2544.28" },
    totalBal: "3790.09",
    ts: "1637566660769",
  }),
  [`GET ${HOST}/api/v5/account/balance`]: ok({
    adjEq: "55415.624719833286",
    details: [
      {
        ccy: "USDT",
        cashBal: "4850.435693622894",
        eq: "4992.890093622894",
        eqUsd: "4991.542013297616",
        liab: "0",
        stgyEq: "150",
        upl: "-7.545600000000006",
      },
      { ccy: "BTC", cashBal: "-0.5", eq: "-0.5", eqUsd: "-23383.75", liab: "0.5", upl: "0" },
      { ccy: "BETH", cashBal: "1", eq: "1", eqUsd: "1503.9", liab: "", upl: "0" },
      { ccy: "USD", cashBal: "20", eq: "20", eqUsd: "20", liab: "", upl: "0" },
      { ccy: "OLD", cashBal: "3", eq: "3", eqUsd: "0", liab: "", upl: "0" },
    ],
    notionalUsd: "120000",
    totalEq: "55837.43556134779",
  }),
  [`GET ${HOST}/api/v5/asset/balances`]: ok(
    { availBal: "37.11827078", bal: "37.11827078", ccy: "ETH", frozenBal: "0" },
    { availBal: "0", bal: "50", ccy: "OKUSD", frozenBal: "50" },
  ),
  [`GET ${HOST}/api/v5/asset/bills`]: ok({
    billId: "12344",
    ccy: "BTC",
    clientId: "",
    balChg: "2",
    bal: "12",
    type: "1",
    ts: "1597026383085",
    notes: "",
  }),
  [`${EARN}/savings/balance`]: ok({
    earnings: "0.0010737388791526",
    redemptAmt: "",
    rate: "0.0100000000000000",
    ccy: "USDT",
    amt: "11.0010737453457821",
    loanAmt: "11.0010630707982819",
    pendingAmt: "0.0000106745475002",
  }),
  [`${EARN}/staking-defi/orders-active`]: ok(
    {
      ordId: "2413499",
      ccy: "DOT",
      state: "1",
      protocolType: "defi",
      term: "0",
      investData: [{ ccy: "DOT", amt: "2" }],
      earningData: [{ ccy: "DOT", earningType: "0", earnings: "0.10615025" }],
      fastRedemptionData: [],
    },
    {
      ordId: "2213257",
      ccy: "USDT",
      state: "2",
      protocolType: "defi",
      term: "30",
      investData: [{ ccy: "USDT", amt: "1" }],
      earningData: [{ ccy: "COMP", earningType: "1", earnings: "0.0000627" }],
      fastRedemptionData: [],
    },
  ),
  [`${EARN}/staking-defi/eth/purchase-redeem-history`]: ok({
    amt: "0.62666630",
    completedTime: "",
    estCompletedTime: "1798300000000",
    redeemingAmt: "0.5",
    requestTime: "1797900000000",
    status: "pending",
    type: "redeem",
  }),
  [`${EARN}/staking-defi/sol/purchase-redeem-history`]: ok({
    amt: "0.1",
    completedTime: "",
    estCompletedTime: "",
    redeemingAmt: "",
    requestTime: "1797900000000",
    status: "pending",
    type: "purchase",
  }),
  // 查询期间，987654321 从 live 变成了 pending_settle。
  [`${EARN}/sfp/dcd/order-history?state=live`]: ok({
    ordId: "987654321",
    state: "live",
    notionalSz: "1.5",
    notionalCcy: "BTC",
    yieldSz: "0.01209057",
    settleSz: "",
  }),
  [`${EARN}/sfp/dcd/order-history?state=pending_settle`]: ok({
    ordId: "987654321",
    state: "pending_settle",
    notionalSz: "1.5",
    notionalCcy: "BTC",
    yieldSz: "0.01209057",
    settleSz: "",
  }),
  [`${EARN}/sfp/dcd/order-history?state=pending_redeem`]: ok(),
  [`${EARN}/flexible-loan/loan-info`]: ok({
    ordId: "12345",
    collateralData: [
      { amt: "0.0000097", ccy: "COMP" },
      { amt: "0.78", ccy: "STX" },
    ],
    collateralNotionalUsd: "1.5078763",
    loanData: [{ amt: "0.86590608", ccy: "USDC" }],
    loanNotionalUsd: "0.8661285",
  }),
};

describeProvider(okx, {
  credentials,
  replies,
  accountIds: ["44705892343619584"],
  expected: {
    "cash:USD": "20",
    "crypto:BTC": "1",
    "crypto:COMP": "0.0000097",
    "crypto:DOT": "2",
    "crypto:ETH": "38.61827078",
    "crypto:OLD": "3",
    "crypto:SOL": "0.1",
    "crypto:STX": "0.78",
    "crypto:USDC": "-0.86590608",
    "crypto:USDT": "5054.8911673682397821",
  },
  // 状态码和内容是用假 key 请求真实接口得到的。
  credentialsRejected: { status: 401, body: { msg: "API key doesn't exist", code: "50119" } },
  rateLimited: { status: 429, body: { msg: "Too Many Requests", code: "50011" } },
});

const fetchPositions = (overrides: Replies = {}) => {
  const { fetch } = replay({ ...replies, ...overrides });
  return okx.fetchPositions(createContext(credentials, fetch));
};

test("签名和用 openssl 独立算出的一致", () => {
  const url = new URL("/api/v5/account/balance?ccy=BTC", `https://${HOST}`);
  expect(okxExchange.sign(url, new Date("2020-12-08T09:08:57.715Z"), credentials)).toEqual({
    "OK-ACCESS-KEY": credentials.apiKey,
    "OK-ACCESS-SIGN": "HiZhvSfMtWJA3uUIVXV3a/bSXNPCWvYFXoGCVS8V4zY=",
    "OK-ACCESS-TIMESTAMP": "2020-12-08T09:08:57.715Z",
    "OK-ACCESS-PASSPHRASE": credentials.passphrase,
  });
});

test("只有平台估过值的币带单价，包装币和法币不带", async () => {
  const { positions, reportedTotal } = await fetchPositions();
  const prices = positions.flatMap((position) =>
    "price" in position && position.price
      ? [[position.instrument.symbol, position.price.toDecimalPlaces(6).toString()]]
      : [],
  );
  expect(prices).toEqual([
    ["USDT", "0.99973"],
    ["BTC", "46767.5"],
  ]);
  expect(reportedTotal?.currency).toBe("USD");
  expect(reportedTotal?.amount.toString()).toBe("3790.09");
});

test("提醒多余的权限，只读的 key 不提醒", async () => {
  const config = `GET ${HOST}/api/v5/account/config`;
  const warnings = async (perm: string) =>
    (await fetchPositions({ [config]: ok({ perm }) })).warnings;
  expect(await warnings("read_only")).toEqual([]);
  expect(await warnings("read_only,trade")).toEqual([
    "这个 API key 带有交易权限，建议换成只读的 key。",
  ]);
  expect((await warnings("read_only,withdraw,trade"))?.[0]).toContain("提币和交易");
});

test("没有开通过活期赚币不算失败，其他错误码算", async () => {
  const savings = `${EARN}/savings/balance`;
  const reply = (code: string) => ({ [savings]: { code, msg: "", data: [] } });
  await expect(fetchPositions(reply("58002"))).resolves.toBeDefined();
  await expect(fetchPositions(reply("50026"))).rejects.toThrow("50026");
});

test("本机时间不准时，用平台时间重新签名", async () => {
  const serverNow = Date.now() + 3_600_000;
  const { fetch } = replay({
    ...replies,
    [`GET ${HOST}/api/v5/public/time`]: ok({ ts: String(serverNow) }),
  });
  const strict = async (input: URL | RequestInfo, init?: RequestInit) => {
    const sent = new Headers(init?.headers).get("ok-access-timestamp");
    if (sent && Math.abs(Date.parse(sent) - serverNow) > 30_000) {
      return Response.json({ msg: "Timestamp request expired", code: "50102" }, { status: 401 });
    }
    return fetch(input, init);
  };
  const { positions } = await okx.fetchPositions(
    createContext(credentials, strict as typeof globalThis.fetch),
  );
  expect(positions.length).toBeGreaterThan(0);
});

const from = new Date("2026-12-10T00:00:00Z");
const to = new Date("2026-12-24T03:59:00Z");
const T = from.getTime() + 3_600_000;

type Row = { billId: string; ts: string; type: string; subType?: string; ccy: string } & {
  balChg: string;
};
const fundingRow = (type: string, balChg: string, extra: Partial<Row> = {}): Row => ({
  billId: `f${type}`,
  ccy: "USDT",
  balChg,
  type,
  ts: String(T),
  ...extra,
});
const tradingRow = (billId: string, balChg: string, extra: Partial<Row> = {}): Row => ({
  billId,
  ccy: "USDT",
  balChg,
  type: "1",
  subType: balChg.startsWith("-") ? "12" : "11",
  ts: String(T + 300),
  ...extra,
});

/** 按文档分页：资金账单用时间翻页，交易账单用编号翻页，都是从新到旧，每页 100 条。 */
function serveBills(funding: Row[], trading: Row[] = []) {
  const requests: string[] = [];
  const newestFirst = (rows: Row[]) => rows.toSorted((a, b) => Number(b.ts) - Number(a.ts));
  const fetchMock = async (input: URL | RequestInfo) => {
    const url = new URL(input as URL);
    const { pathname, searchParams: query } = url;
    requests.push(pathname);
    const after = query.get("after");
    if (pathname.startsWith("/api/v5/asset/bills")) {
      const rows = newestFirst(funding).filter((row) => !after || Number(row.ts) < Number(after));
      return Response.json(ok(...rows.slice(0, 100)));
    }
    if (pathname === "/api/v5/account/bills-archive") {
      const rows = newestFirst(trading).filter((row) => row.subType === query.get("subType"));
      const start = after ? rows.findIndex((row) => row.billId === after) + 1 : 0;
      return Response.json(ok(...rows.slice(start, start + 100)));
    }
    return Response.json(replies[`GET ${url.host}${pathname}`] ?? ok());
  };
  return { ctx: createContext(credentials, fetchMock as typeof fetch), requests };
}

async function fetchFlows(funding: Row[], trading: Row[] = [], range = { from, to }) {
  const { ctx, requests } = serveBills(funding, trading);
  const flows = await okx.fetchCashFlows!(ctx, range);
  const changes = Object.fromEntries(
    flows.map((flow) => [flow.externalId, flow.amount.toString()]),
  );
  expect(Object.keys(changes)).toHaveLength(flows.length);
  return { flows, changes, requests };
}

async function fetchBillWarnings(funding: Row[]) {
  const { warnings = [] } = await okx.fetchPositions(serveBills(funding).ctx);
  return warnings.filter((warning) => warning.includes("资金账单"));
}

const EXTERNAL: [type: string, name: string, balChg: string][] = [
  ["1", "充值", "5"],
  ["2", "提现", "-5"],
  ["13", "撤销提现", "5"],
  ["221", "提币手续费支出", "-1"],
  ["222", "提币手续费退款", "1"],
  ["116", "C2C 卖出", "-5"],
  ["117", "C2C 买入", "5"],
  ["118", "C2C 取消", "5"],
  ["132", "C2C 客服冻结", "-5"],
  ["133", "C2C 客服解冻", "5"],
  ["134", "C2C 客服转交", "-5"],
  ["200", "买币", "5"],
  ["20", "转出至子账户", "-5"],
  ["21", "从子账户转入", "5"],
  ["22", "转出到主账户", "-5"],
  ["23", "主账户转入", "5"],
  ["361", "已关闭的子账户转入", "5"],
  ["72", "收币", "5"],
  ["73", "送币", "-5"],
  ["74", "送币退还", "5"],
  ["313", "发送礼物", "-5"],
  ["314", "收到礼物", "5"],
  ["315", "礼物退回", "5"],
  ["476", "云交易所转出", "-5"],
  ["477", "云交易所转入", "5"],
];

test.each(EXTERNAL)("资金账单 %s（%s）记为出入金", async (type, _name, balChg) => {
  const row = fundingRow(type, balChg);
  const { flows } = await fetchFlows([row]);
  expect(flows).toHaveLength(1);
  expect(flows[0]).toMatchObject({
    externalId: `funding:f${type}`,
    occurredAt: new Date(T),
    instrument: { kind: "crypto", symbol: "USDT" },
  });
  expect(flows[0]!.amount.toString()).toBe(balChg);
  expect(await fetchBillWarnings([row])).toEqual([]);
});

test("奖励、利息、产品本金和自己账户间的划转，不记也不提醒", async () => {
  const groups = {
    奖励返佣分润: "28 48 68 83 89 139 146 150 151 152 172 173 185 189 223 229 232 233 263 265 266",
    更多奖励: "271 299 300 328 333 350 354 400 408 516 523",
    费用: "84 181 220 346 347",
    赚币和质押: "75 76 77 78 80 82 124 137 138 174 329 330 331 332 348 349 509 511 518",
    定期赚币: "304 305 306 307 308 309 339 340 341 342 343 344",
    结构化产品:
      "160 161 162 163 202 203 204 205 207 208 209 210 225 226 227 228 240 241 242 243 249 250 251 252",
    兑换: "135 272 273",
    借币: "175 176 177 178 179 180 212 215 217 218",
    不可交易资产: "195 196 197 198 199",
    自己的交易账户: "130 131 311",
  };
  const rows = Object.values(groups)
    .flatMap((types) => types.split(" "))
    .map((type, i) => fundingRow(type, "5", { ts: String(T + i) }));
  expect(rows).toHaveLength(113);
  expect((await fetchFlows(rows)).flows).toEqual([]);
  expect(await fetchBillWarnings(rows)).toEqual([]);
});

test("文档没写清楚或没有列出的类型，提醒用户但不计入", async () => {
  const unclear = "47 49 187 270 284 285 286 287 288 289 303 345 351 372 373 999".split(" ");
  const rows = unclear.map((type) => fundingRow(type, "5"));
  rows.push(fundingRow("999", "-3", { billId: "again" }));
  expect((await fetchFlows(rows)).flows).toEqual([]);
  const warnings = await fetchBillWarnings(rows);
  expect(warnings).toHaveLength(unclear.length);
  for (const type of unclear) {
    const count = type === "999" ? 2 : 1;
    expect(warnings).toContainEqual(expect.stringContaining(`${count} 笔类型为 ${type} 的`));
  }
});

test("金额为零和 28 天以前的账单不提醒", async () => {
  const old = String(Date.parse("2026-12-24T04:00:00Z") - 28 * 24 * 3_600_000 - 1);
  const rows = [fundingRow("999", "0"), fundingRow("998", "5", { ts: old })];
  expect(await fetchBillWarnings(rows)).toEqual([]);
});

test("成对的账单相加，等于真正转走的数量", async () => {
  const total = async (...rows: Row[]) => {
    const { flows } = await fetchFlows(rows.map((row, i) => ({ ...row, billId: String(i) })));
    return flows.reduce((sum, { amount }) => sum.plus(amount), new Decimal(0)).toString();
  };
  const sell = fundingRow("116", "-100");
  const cancel = fundingRow("118", "100");
  expect(await total(sell, cancel)).toBe("0");
  expect(await total(sell, cancel, sell)).toBe("-100");
  expect(await total(sell, fundingRow("118", "40"))).toBe("-60");
  const frozen = fundingRow("132", "-30");
  expect(await total(frozen, fundingRow("133", "30"))).toBe("0");
  expect(await total(frozen, fundingRow("133", "30"), fundingRow("134", "-30"))).toBe("-30");
  const withdrawal = [fundingRow("2", "-0.029809"), fundingRow("221", "-0.007")];
  expect(await total(...withdrawal)).toBe("-0.036809");
  expect(await total(...withdrawal, fundingRow("13", "0.029809"), fundingRow("222", "0.007"))).toBe(
    "0",
  );
});

test("只用账单，不再读充值提现记录", async () => {
  const { requests } = await fetchFlows([fundingRow("1", "5")]);
  expect([...new Set(requests)].toSorted()).toEqual([
    "/api/v5/account/bills-archive",
    "/api/v5/asset/bills",
  ]);
});

test("包装币和法币记到对应的资产", async () => {
  const { flows } = await fetchFlows([
    fundingRow("1", "3", { ccy: "OKSOL" }),
    fundingRow("117", "20", { ccy: "EUR" }),
  ]);
  expect(flows.map(({ instrument }) => `${instrument.kind}:${instrument.symbol}`)).toEqual([
    "crypto:SOL",
    "cash:EUR",
  ]);
});

test("和自己资金账户之间的划转两边抵消", async () => {
  const { flows } = await fetchFlows(
    [
      fundingRow("131", "-100"),
      fundingRow("130", "30"),
      fundingRow("311", "0.01"),
      // 资金账户那边的账单稍早，刚好落在时间范围外。
      fundingRow("131", "-7", { billId: "edge", ts: String(from.getTime() - 200) }),
    ],
    [
      tradingRow("t1", "100"),
      tradingRow("t2", "-30"),
      tradingRow("t3", "-0.01"),
      tradingRow("t4", "7", { ts: String(from.getTime() + 200) }),
    ],
  );
  expect(flows).toEqual([]);
});

test("不经过自己资金账户的划转记为出入金，每条只抵消一次", async () => {
  const later = String(T + 120_000);
  const { changes } = await fetchFlows(
    [fundingRow("131", "-100")],
    [
      // 不能配对的排在前面，确认它们不会占掉 own 的配对。
      tradingRow("other-coin", "100", { ccy: "USDC" }),
      tradingRow("other-time", "100", { ts: later }),
      tradingRow("other-amount", "99"),
      tradingRow("own", "100"),
      tradingRow("same-amount", "100"),
      tradingRow("out", "-100"),
    ],
  );
  expect(changes).toEqual({
    "trading:same-amount": "100",
    "trading:other-coin": "100",
    "trading:other-time": "100",
    "trading:other-amount": "99",
    "trading:out": "-100",
  });
});

test("刚发生、还没有配对的划转留到下次更新", async () => {
  const recent = tradingRow("recent", "100", { ts: String(to.getTime() - 59_000) });
  expect((await fetchFlows([], [recent])).flows).toEqual([]);
  const next = { from, to: new Date(to.getTime() + 3_600_000) };
  expect((await fetchFlows([], [recent], next)).changes).toEqual({ "trading:recent": "100" });
});

test("翻页取全，同一毫秒的账单跨页时不漏也不重复", async () => {
  const at = (i: number) => String(T + (i >= 148 && i < 153 ? 150_000 : i * 1_000));
  const numbers = Array.from({ length: 250 }, (_, i) => i);
  const { flows, requests } = await fetchFlows(
    numbers.map((i) => fundingRow("1", "1", { billId: String(i), ts: at(i) })),
    numbers.map((i) => tradingRow(String(i), "1", { ts: at(i) })),
  );
  expect(flows).toHaveLength(500);
  expect(requests.filter((path) => path.startsWith("/api/v5/asset/"))).toHaveLength(3);
});

test("只取时间范围内的，读到更早的账单就停止翻页", async () => {
  const deposit = (billId: string, ts: number) => fundingRow("1", "1", { billId, ts: String(ts) });
  const start = from.getTime();
  const { changes, requests } = await fetchFlows([
    ...Array.from({ length: 300 }, (_, i) => deposit(`old${i}`, start - 60_001 - i)),
    deposit("before", start - 1),
    deposit("first", start),
    deposit("last", to.getTime()),
    deposit("later", to.getTime() + 1),
  ]);
  expect(Object.keys(changes)).toEqual(["funding:last", "funding:first"]);
  expect(requests.filter((path) => path.startsWith("/api/v5/asset/"))).toHaveLength(1);
});

test("超过一个月的范围改用历史账单接口", async () => {
  const range = { from: new Date("2026-10-01T00:00:00Z"), to };
  const { changes, requests } = await fetchFlows([fundingRow("1", "5")], [], range);
  expect(changes).toEqual({ "funding:f1": "5" });
  expect(requests).toContain("/api/v5/asset/bills-history");
  expect(requests).not.toContain("/api/v5/asset/bills");
});
