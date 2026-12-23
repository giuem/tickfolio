import { expect, test, vi } from "vite-plus/test";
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

const depositRow = (depId: string, ts: number, state = "2") => ({
  amt: "1",
  ccy: "USDT",
  chain: "USDT-TRC20",
  depId,
  state,
  ts: String(ts),
});
const withdrawalRow = (wdId: string, ts: number, extra: object = {}) => ({
  amt: "0.029809",
  ccy: "ETH",
  fee: "0.007",
  feeCcy: "ETH",
  nonTradableAsset: false,
  state: "2",
  ts: String(ts),
  wdId,
  ...extra,
});

const from = new Date("2026-12-01T00:00:00Z");
const to = new Date("2026-12-24T00:00:00Z");
const T = from.getTime();

/** 按文档返回 after 之前最新的 100 条。 */
async function fetchFlows(deposits: { ts: string }[], withdrawals: { ts: string }[] = []) {
  const requests: string[] = [];
  const fetchMock = async (input: URL | RequestInfo) => {
    const url = new URL(input as URL);
    requests.push(url.pathname);
    const after = Number(url.searchParams.get("after") ?? Infinity);
    const rows = url.pathname.endsWith("/deposit-history") ? deposits : withdrawals;
    const page = rows
      .filter((row) => Number(row.ts) < after)
      .toSorted((a, b) => Number(b.ts) - Number(a.ts))
      .slice(0, 100);
    return Response.json(ok(...page));
  };
  const ctx = createContext(credentials, fetchMock as typeof fetch);
  const flows = await okx.fetchCashFlows!(ctx, { from, to });
  return {
    requests: requests.filter((path) => path.endsWith("/deposit-history")).length,
    flows: flows.map((flow) => [
      flow.externalId,
      flow.instrument.symbol,
      flow.amount.toString(),
      flow.occurredAt.getTime(),
    ]),
  };
}

test("翻页取全，同一毫秒的记录跨页时不漏也不重复", async () => {
  const rows = Array.from({ length: 250 }, (_, i) =>
    depositRow(`d${i}`, T + (i >= 148 && i < 153 ? 150_000 : i * 1_000)),
  );
  const { flows, requests } = await fetchFlows(rows);
  expect(new Set(flows.map(([id]) => id)).size).toBe(250);
  expect(flows).toHaveLength(250);
  expect(requests).toBe(3);
});

test("只取时间范围内的，读到更早的记录就停止翻页", async () => {
  const older = Array.from({ length: 300 }, (_, i) => depositRow(`old${i}`, T - 1 - i));
  const { flows, requests } = await fetchFlows([
    ...older,
    depositRow("first", T),
    depositRow("last", to.getTime()),
    depositRow("later", to.getTime() + 1),
  ]);
  expect(flows.map(([id]) => id)).toEqual(["deposit:last", "deposit:first"]);
  expect(requests).toBe(1);
});

test("没有到账的充值、没有成功的提现不算", async () => {
  const depositStates = ["0", "1", "2", "8", "11", "12", "13", "14", "17"];
  const withdrawalStates = "19 17 10 0 4 5 6 8 9 12 7 1 15 16 -3 -2 -1 2".split(" ");
  const { flows } = await fetchFlows(
    depositStates.map((state) => depositRow(state, T, state)),
    [
      ...withdrawalStates.map((state) => withdrawalRow(state, T, { state })),
      withdrawalRow("old-token", T, { nonTradableAsset: true }),
    ],
  );
  expect(flows.map(([id]) => id)).toEqual(["deposit:1", "deposit:2", "withdrawal:2"]);
});

test("提现金额加上手续费，等于余额减少的数量", async () => {
  const { flows } = await fetchFlows(
    [depositRow("7", T)],
    [
      withdrawalRow("7", T),
      withdrawalRow("8", T, { ccy: "CELT", amt: "100", fee: "2", feeCcy: "USDT" }),
      withdrawalRow("9", T, { ccy: "OKSOL", amt: "3", fee: "0", feeCcy: "SOL" }),
    ],
  );
  expect(flows).toEqual([
    ["deposit:7", "USDT", "1", T],
    ["withdrawal:7", "ETH", "-0.036809", T],
    ["withdrawal:8", "CELT", "-100", T],
    ["withdrawal:8:fee", "USDT", "-2", T],
    ["withdrawal:9", "SOL", "-3", T],
  ]);
});
