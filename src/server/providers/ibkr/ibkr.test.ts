import { randomBytes } from "node:crypto";
import { eq, sum } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { connectAccount, syncAccount } from "../../accounts/sync";
import { toDay } from "../../calendar";
import {
  accounts,
  cashFlows,
  dailyValues,
  fxRates,
  positions,
  prices,
  snapshots,
} from "../../db/schema";
import { createTestDatabase } from "../../db/testing";
import { Decimal } from "../../decimal";
import { JobEngine } from "../../jobs/engine";
import { TemporaryError, toProviderError } from "../errors";
import { getProvider } from "../registry";
import { createContext, describeProvider, replay } from "../testing";
import type { ProviderPosition } from "../types";
import { ibkr } from "./index";
import {
  accepted,
  cashRow,
  cashTransaction,
  failed,
  margin,
  nav,
  position,
  rates,
  report,
  sampleReport,
  second,
  type Sections,
  statement,
} from "./sample";

/** 等待时只推进假时钟，不真的等。 */
vi.mock("node:timers/promises", () => ({
  setTimeout: async (delay: number, _value: unknown, { signal }: { signal: AbortSignal }) => {
    signal.throwIfAborted();
    vi.setSystemTime(Date.now() + delay);
  },
}));

const START = new Date("2026-12-24T06:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

const credentials = { token: "833145478193195254070598", queryId: "1099104" };
const HOST = "ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService";
const SEND = `GET ${HOST}/SendRequest`;
const GET = `GET ${HOST}/GetStatement`;

describeProvider(ibkr, {
  credentials,
  replies: { [SEND]: accepted, [GET]: sampleReport },
  accountIds: ["U1111111", "U2222222"],
  expected: {
    // -5000.25 + 800，加上应计的 5.37。
    "cash:USD": "-4194.88",
    "cash:HKD": "20000",
    "cash:CNY": "1000",
    "stock:AAPL": "60",
    "stock:BRK.B": "3",
    "stock:00700": "200",
    "stock:600519": "10",
    "stock:VWRA": "30",
    "option:AAPL270115C00250000": "200",
    "option:AAPL270115P00200000": "-100",
    "other:T 4 1/8 11/15/32": "10000",
  },
  credentialsRejected: { body: failed("1012") },
  rateLimited: { body: failed("1018") },
});

function setup(body: string) {
  const { fetch, requests } = replay({ [SEND]: accepted, [GET]: body });
  return { ctx: createContext(credentials, fetch), requests };
}
const fetchReport = (body: string) => ibkr.fetchPositions(setup(body).ctx);

let tokens = 0;
/** 依次返回准备好的内容，最后一个会一直重复。每次用新的 Token，因为同一个 Token 的请求要间隔开。 */
function replayInOrder(...bodies: string[]) {
  const times: number[] = [];
  const { fetch, requests } = replay({}, () => {
    times.push(Date.now() - START.getTime());
    return new Response(bodies.length > 1 ? bodies.shift() : bodies[0]);
  });
  const ctx = createContext({ ...credentials, token: `token-${++tokens}` }, fetch);
  return { ctx, requests, times };
}

const valueOf = (item: ProviderPosition) =>
  "quantity" in item
    ? item.quantity.times(item.price ?? 1).times(rates[item.instrument.currency]!)
    : new Decimal(NaN);

describe("持仓", () => {
  test("合计等于报表的净值", async () => {
    const { positions, reportedTotal } = await fetchReport(sampleReport);
    const total = positions.reduce((sum, item) => sum.plus(valueOf(item)), new Decimal(0));
    expect(total.toString()).toBe("44204.92");
    expect(reportedTotal!.amount.toString()).toBe("44204.92");
    expect(reportedTotal!.currency).toBe("USD");
  });

  test("资产写法和单价", async () => {
    const { positions } = await fetchReport(sampleReport);
    const rows = positions.map((item) => [
      item.instrument.kind,
      item.instrument.market,
      item.instrument.symbol,
      item.instrument.currency,
      "price" in item ? item.price?.toString() : undefined,
    ]);
    expect(rows.slice(0, 13)).toEqual([
      ["cash", undefined, "USD", "USD", undefined],
      ["cash", undefined, "HKD", "HKD", undefined],
      ["cash", undefined, "CNY", "CNY", undefined],
      ["stock", "US", "AAPL", "USD", "228.1"],
      ["stock", "US", "BRK.B", "USD", "468"],
      ["stock", "HK", "00700", "HKD", "512"],
      ["stock", "CN", "600519", "CNY", "1480"],
      ["stock", "LSEETF", "VWRA", "USD", "131.52"],
      ["option", "US", "AAPL270115C00250000", "USD", "9.8"],
      ["option", "US", "AAPL270115P00200000", "USD", "3.25"],
      ["other", "BOND", "T 4 1/8 11/15/32", "USD", "0.985"],
      ["cash", undefined, "USD", "USD", undefined],
      ["cash", undefined, "USD", "USD", undefined],
    ]);
    expect(positions[0]!.instrument.name).toBe("美元现金");
    // 应计款项并入现金，不单独成组，否则页面会把它当成 DeFi 仓位。
    expect(positions.every((position) => position.group === undefined)).toBe(true);
  });

  test("成本价由总成本算出，期权和空头也是每一份的正数，没有勾选时为空", async () => {
    const option = {
      assetCategory: "OPT",
      listingExchange: "CBOE",
      multiplier: "100",
      markPrice: "3.25",
    };
    const OpenPositions = [
      position("AAPL", {
        position: "50",
        markPrice: "228.1",
        positionValue: "11405",
        costBasisMoney: "10000",
      }),
      position("AAPL  270115P00200000", {
        ...option,
        position: "-1",
        positionValue: "-325",
        costBasisMoney: "-410",
      }),
      position("MSFT", { position: "1", markPrice: "400", positionValue: "400" }),
    ].join("");
    const { positions } = await fetchReport(report(statement("U1", { ...margin, OpenPositions })));
    const costs = positions
      .filter(({ instrument }) => instrument.kind !== "cash")
      .map((item) => ("unitCost" in item ? item.unitCost?.toString() : undefined));
    expect(costs).toEqual(["200", "4.1", undefined]);
  });

  test("期货只提醒，不按名义价值计入", async () => {
    const { warnings } = await fetchReport(sampleReport);
    expect(warnings).toEqual(["期货和差价合约只计盈亏，不单独列出：ESH7。"]);
  });

  test("不认识的资产类别会报错，不会漏掉", async () => {
    const OpenPositions = position("XYZ", {
      assetCategory: "NEW",
      position: "1",
      markPrice: "1",
      positionValue: "1",
    });
    await expect(
      fetchReport(report(statement("U1", { ...margin, OpenPositions }))),
    ).rejects.toThrow("还不支持的资产类别 NEW（XYZ）");
  });

  test("子账户的基础货币不同时，不提供合计", async () => {
    const other = { ...second, AccountInformation: "HKD" };
    const { reportedTotal } = await fetchReport(
      report(statement("U1", margin), statement("U2", other)),
    );
    expect(reportedTotal).toBeUndefined();
  });

  test("没有入金的子账户可以是空的", async () => {
    const empty: Sections = {
      AccountInformation: "USD",
      EquitySummaryInBase: "",
      CashReport: "",
      OpenPositions: "",
      CashTransactions: "",
      Transfers: "",
    };
    const { positions } = await fetchReport(
      report(statement("U1", second), statement("U2", empty)),
    );
    expect(positions).toHaveLength(3);
    await expect(fetchReport(report(statement("U2", empty)))).rejects.toThrow("没有净值");
    const unknown = { ...second, EquitySummaryInBase: nav("20261222", { total: "3081" }) };
    await expect(
      fetchReport(report(statement("U1", second), statement("U2", unknown))),
    ).rejects.toThrow("缺少 2026-12-23 的净值");
  });
});

describe("出入金", () => {
  const all = { from: new Date("2026-01-01T00:00:00Z"), to: START };

  test("只算入金、出金和转移，日期和持仓一致", async () => {
    const { ctx, requests } = setup(sampleReport);
    const { takenAt } = await ibkr.fetchPositions(ctx);
    const flows = await ibkr.fetchCashFlows!(ctx, all);
    expect(
      flows.map(({ externalId, instrument, amount, occurredAt }) => [
        externalId,
        instrument.symbol,
        amount.toString(),
        toDay(occurredAt),
      ]),
    ).toEqual([
      ["U1111111:9001", "HKD", "20000", "2026-12-24"],
      ["U1111111:9002", "USD", "-300", "2026-12-11"],
      ["U1111111:9100", "AAPL", "-10", "2026-12-24"],
      ["U1111111:9101", "USD", "-800", "2026-12-24"],
      ["U1111111:9102", "BRK.B", "3", "2026-12-24"],
      ["U2222222:9100", "AAPL", "10", "2026-12-24"],
      ["U2222222:9101", "USD", "800", "2026-12-24"],
    ]);
    // 纽约 12 月 23 日 16:00 收盘。
    expect(takenAt).toEqual(new Date("2026-12-23T21:00:00Z"));
    expect(requests.map(({ name }) => name)).toEqual([SEND, GET]);
  });

  test("快照当时已经包含的不再返回", async () => {
    const { ctx } = setup(sampleReport);
    const { takenAt } = await ibkr.fetchPositions(ctx);
    expect(await ibkr.fetchCashFlows!(ctx, { from: takenAt!, to: START })).toEqual([]);
  });

  test("报表补不齐时报错", async () => {
    const { ctx } = setup(sampleReport);
    const from = new Date("2025-12-01T00:00:00Z");
    await expect(ibkr.fetchCashFlows!(ctx, { from, to: START })).rejects.toThrow("超过 365 天");
  });
});

describe("分红和利息", () => {
  const all = { from: new Date("2026-01-01T00:00:00Z"), to: START };

  test("分红关联到股票，出入金不算", async () => {
    const dividend = cashTransaction("Payment In Lieu Of Dividends", {
      amount: "8",
      transactionID: "9007",
      assetCategory: "STK",
      symbol: "BRK B",
      description: "伯克希尔",
      listingExchange: "NYSE",
      multiplier: "1",
    });
    const sections = { ...margin, CashTransactions: margin.CashTransactions + dividend };
    const { ctx } = setup(report(statement("U1", sections)));
    const items = (await ibkr.fetchIncomes!(ctx, all))!;
    expect(items.map((item) => [item.kind, item.amount.toString()])).toEqual([
      ["dividend", "12.5"],
      ["tax", "-3.75"],
      ["interest", "-21.4"],
      ["fee", "-4.5"],
      ["dividend", "8"],
    ]);
    expect(items.at(-1)!.instrument).toEqual({ kind: "stock", market: "US", symbol: "BRK.B" });
  });

  test("两条明细共用一个流水号时都保留", async () => {
    const shared = [
      cashTransaction("Broker Interest Paid", { amount: "-0.14", transactionID: "9008" }),
      cashTransaction("Broker Interest Received", { amount: "0.02", transactionID: "9008" }),
    ].join("");
    const sections = { ...margin, CashTransactions: margin.CashTransactions + shared };
    const { ctx } = setup(report(statement("U1", sections)));
    const items = (await ibkr.fetchIncomes!(ctx, all))!;
    expect(items.slice(-2).map((item) => [item.externalId, item.amount.toString()])).toEqual([
      ["U1:9008/1", "-0.14"],
      ["U1:9008", "0.02"],
    ]);
  });

  test("Query 没有勾选明细时提醒，不当作没有分红", async () => {
    const sections = {
      ...margin,
      CashReport:
        cashRow("BASE_SUMMARY", "-2300.25") + cashRow("USD", "-2300.25", { dividends: "12.5" }),
      CashTransactions: "",
    };
    const { ctx } = setup(report(statement("U1", sections)));
    const { warnings } = await ibkr.fetchPositions(ctx);
    expect(warnings).toContainEqual(expect.stringContaining("勾选 Dividends"));
    expect(await ibkr.fetchIncomes!(ctx, all)).toBeUndefined();
  });

  test("有普通分红的明细，但没有勾选代替分红的付款时，也要提醒", async () => {
    const totals = { dividends: "12.5", paymentInLieu: "0.96" };
    const sections = {
      ...margin,
      CashReport: cashRow("BASE_SUMMARY", "-2300.25") + cashRow("USD", "-2300.25", totals),
    };
    const { ctx } = setup(report(statement("U1", sections)));
    const { warnings } = await ibkr.fetchPositions(ctx);
    expect(warnings).toContainEqual(
      expect.stringContaining("勾选 Payment in Lieu of Dividends，下次"),
    );
    expect(await ibkr.fetchIncomes!(ctx, all)).toBeUndefined();
  });
});

describe("Query 设置", () => {
  const broken = (sections: Sections, header = {}) =>
    report(statement("U1", { ...margin, ...sections }, header));
  const cases: [string, string, string][] = [
    [
      "缺少几节",
      broken({ OpenPositions: undefined, Transfers: undefined }),
      "没有勾选 Open Positions、Transfers",
    ],
    ["缺少 Cash Report", broken({ CashReport: undefined }), "没有勾选 Cash Report"],
    ["缺少 NAV", broken({ EquitySummaryInBase: undefined }), "Net Asset Value (NAV) in Base"],
    [
      "缺少 Cash Transactions",
      broken({ CashTransactions: undefined }),
      "没有勾选 Cash Transactions",
    ],
    [
      "缺少字段",
      broken({ OpenPositions: '<OpenPosition levelOfDetail="SUMMARY" symbol="AAPL"/>' }),
      "Open Positions 没有勾选字段 Asset Class、Description、Currency、Listing Exchange、Multiplier、Quantity、Mark Price、Position Value",
    ],
    ["持仓为空但净值里有", broken({ OpenPositions: "" }), "Open Positions 没有勾选选项 Summary"],
    [
      "现金只有汇总",
      broken({ CashReport: cashRow("BASE_SUMMARY", "-2300.25") }),
      "Cash Report 没有勾选选项 Currency Breakout",
    ],
    ["现金为空但净值里有", broken({ CashReport: "" }), "没有勾选选项 Currency Breakout"],
    [
      "没有入金明细",
      broken({
        CashTransactions: cashTransaction("Dividends", { amount: "1", transactionID: "1" }),
      }),
      "没有勾选选项 Deposits & Withdrawals",
    ],
    ["周期不对", broken({}, { period: "LastBusinessDay" }), "Period 要选 Last 365 Calendar Days"],
    ["日期格式不对", broken({}, { fromDate: "12/24/2025" }), "Date Format 要选 yyyyMMdd"],
    [
      "按天拆分",
      report(statement("U1", margin), statement("U1", margin)),
      "Breakout by Day 要选 No",
    ],
  ];

  test.each(cases)("%s", async (_name, body, message) => {
    const error = await fetchReport(body).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(TemporaryError);
    expect((error as Error).message).toContain(message);
  });
});

describe("等待报表", () => {
  test("没有准备好时继续等，间隔符合每分钟 10 次的限制", async () => {
    const { ctx, requests, times } = replayInOrder(
      accepted,
      failed("1019"),
      failed("1004"),
      sampleReport,
    );
    await ibkr.fetchPositions(ctx);
    expect(times).toEqual([0, 7_000, 14_000, 21_000]);
    expect(requests.map(({ url }) => url.searchParams.get("q"))).toEqual([
      "1099104",
      "1234567890",
      "1234567890",
      "1234567890",
    ]);
    // 官方要求带上 User-Agent，否则返回 403。
    for (const { init, url } of requests) {
      expect(new Headers(init.headers).get("user-agent")).toMatch(/^Node\.js\/\d/);
      expect(url.searchParams.get("v")).toBe("3");
    }
  });

  test("一直没有准备好时，在任务时限之前放弃", async () => {
    const { ctx, times } = replayInOrder(accepted, failed("1019"));
    await expect(ibkr.fetchPositions(ctx)).rejects.toThrow("还没有生成好报表");
    expect(times.at(-1)).toBeLessThan(600_000 - 20_000);
  });

  test("收到停止信号后不再请求", async () => {
    const stopping = new AbortController();
    const { ctx, requests } = replayInOrder(accepted, failed("1019"));
    stopping.abort();
    await expect(ibkr.fetchPositions({ ...ctx, signal: stopping.signal })).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  test("错误码分类", async () => {
    const codes = {
      credentials: ["1010", "1011", "1012", "1013", "1014", "1015", "1016", "1020"],
      rate_limited: ["1018", "1025"],
      temporary: ["1001", "1003", "1009", "1017", "1021", "9999"],
    };
    for (const [kind, list] of Object.entries(codes)) {
      for (const code of list) {
        const { ctx } = replayInOrder(failed(code));
        const error = await ibkr.fetchPositions(ctx).catch(toProviderError);
        expect(error, code).toMatchObject({ kind });
      }
    }
  });
});

test("Token 到期前 14 天开始提醒", async () => {
  const warningsFor = async (expiresOn?: string) => {
    const { ctx } = setup(report(statement("U1", second)));
    const input =
      ibkr.auth.type === "fields" && ibkr.auth.schema.parse({ ...credentials, expiresOn });
    const { warnings } = await ibkr.fetchPositions({ ...ctx, credentials: input || credentials });
    return warnings;
  };
  expect(await warningsFor()).toEqual([]);
  expect(await warningsFor("")).toEqual([]);
  expect(await warningsFor("2027-01-08")).toEqual([]);
  expect((await warningsFor("2027-01-07"))![0]).toContain("2027-01-07 到期");
});

/** 连接第二个样例账户，之后可以换报表再更新。 */
async function connect() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { db, url } = await createTestDatabase();
  let body = report(statement("U1", second));
  const { fetch, requests } = replay({}, (name) => new Response(name === SEND ? accepted : body));
  const deps = { db, key: randomBytes(32), fetch, findProvider: getProvider };
  const id = await connectAccount(deps, getProvider("ibkr"), { name: "IBKR" }, credentials);
  return {
    db,
    id,
    engine: new JobEngine(url, deps),
    sync: () => syncAccount(deps, id),
    /** 之后的报表多了一个交易日，这天入金 500。 */
    addDeposit: () => {
      const deposit = { amount: "500", reportDate: "20261224", transactionID: "9201" };
      body = report(
        statement("U1", {
          ...second,
          EquitySummaryInBase: nav("20261224", { cash: "1300", stock: "2281", total: "3581" }),
          CashReport: cashRow("USD", "1300", { depositWithdrawals: "500" }),
          CashTransactions: cashTransaction("Deposits/Withdrawals", deposit),
        }),
      );
    },
    countReports: () => requests.filter(({ name }) => name === SEND).length,
  };
}

test("重复拉取同一份报表，不产生新的出入金", async () => {
  // 纽约 24 日已经收盘，但连接时只能取到 23 日的报表。24 日的入金在连接之前发生，也要记录。
  vi.setSystemTime(new Date("2026-12-25T06:00:00Z"));
  const { db, sync, addDeposit, countReports } = await connect();
  // 第一份快照已经包含报表里的转入。
  expect(await db.select().from(cashFlows)).toEqual([]);
  expect(await sync()).toBeUndefined();
  addDeposit();
  expect(await sync()).toBeUndefined();
  expect(await sync()).toBeUndefined();

  const taken = await db.select().from(snapshots).orderBy(snapshots.id);
  expect(taken.map(({ takenAt }) => toDay(takenAt))).toEqual([
    "2026-12-24",
    "2026-12-24",
    "2026-12-25",
    "2026-12-25",
  ]);
  expect(await db.select().from(cashFlows)).toMatchObject([
    { externalId: "U1:9201", amount: "500", date: "2026-12-25" },
  ]);
  const held = await db.select().from(positions).where(eq(positions.snapshotId, taken[3]!.id));
  expect(held).toHaveLength(2);
  expect(countReports()).toBe(4);
});

test("隔着节假日才更新，入金那天也没有假盈亏，总额核对不受之后的行情影响", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { db, id, engine, sync, addDeposit } = await connect();
  await db.insert(fxRates).values([
    { date: "2026-12-01", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-12-01", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  await engine.settleAccount(id);

  // 25 日休市，26 日才取到 24 日的报表。此前每天的数据已经算到 26 日，行情涨了 10%。
  vi.setSystemTime(new Date("2026-12-26T06:00:00Z"));
  await db
    .update(prices)
    .set({ price: "250.91", asOf: new Date() })
    .where(eq(prices.isLatest, true));
  await engine.refreshPrices();
  addDeposit();
  expect(await sync()).toBeUndefined();
  await engine.settleAccount(id);

  const rows = await db
    .select({
      date: dailyValues.date,
      value: sum(dailyValues.value),
      netFlow: sum(dailyValues.netFlow),
      gain: sum(dailyValues.gain),
    })
    .from(dailyValues)
    .where(eq(dailyValues.currency, "USD"))
    .groupBy(dailyValues.date)
    .orderBy(dailyValues.date);
  const numbers = rows.map(({ date, ...row }) => [date, ...Object.values(row).map(Number)]);
  expect(numbers).toEqual([
    ["2026-12-24", 3081, 3081, 0],
    ["2026-12-25", 3581, 500, 0],
    ["2026-12-26", 3809.1, 0, 228.1],
  ]);
  const [account] = await db.select().from(accounts);
  expect(account).toMatchObject({ lastError: null, warnings: [] });
});
