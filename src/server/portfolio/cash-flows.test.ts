import { eq } from "drizzle-orm";
import { expect, test } from "vite-plus/test";
import { accounts, cashFlows, contributions, dailyValues, fxRates } from "../db/schema";
import { correctCashFlow, getCashFlows } from "./cash-flows";
import { getOverview } from "./overview";
import { getPerformance } from "./performance";
import { present } from "./present";
import { at, coin, createPortfolio, holding, usd } from "./testing";

const bitcoin = coin("BTC");
type Portfolio = Awaited<ReturnType<typeof createPortfolio>>;
async function list(
  { db }: Portfolio,
  currency: "USD" | "CNY" = "USD",
  { page = 1, pageSize = 50 } = {},
) {
  const result = await db.transaction((tx) => getCashFlows(tx, { currency, page, pageSize }));
  return present(result, { hidden: false });
}

async function inferredDeposit() {
  const portfolio = await createPortfolio("2026-12-10");
  const account = await portfolio.connect("甲");
  await account.hold(at("2026-12-06"), [holding(usd, "1000")]);
  await account.hold(at("2026-12-08"), [holding(usd, "1050")]);
  await account.hold(at("2026-12-09"), [holding(usd, "1080")]);
  await account.recompute();
  return { portfolio, account };
}

test("按当天的价格和汇率换算，新的在前，合计包含其他页的", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  await portfolio.db
    .insert(fxRates)
    .values({ date: "2026-12-09", currency: "CNY", perUsd: "8", source: "test" });
  const [recorded, inferred] = [
    await portfolio.connect("币安", "recorded"),
    await portfolio.connect("长桥"),
  ];
  await recorded.hold(at("2026-12-07"), [holding(bitcoin, "1")]);
  await recorded.record(at("2026-12-08"), bitcoin, "0.5");
  await recorded.record(at("2026-12-09"), bitcoin, "-0.2");
  await inferred.hold(at("2026-12-09"), [holding(usd, "100")]);
  await portfolio.setPrices(bitcoin, {
    "2026-12-07": "80000",
    "2026-12-08": "90000",
    "2026-12-09": "100000",
  });
  await recorded.recompute();
  await inferred.recompute();
  const { flows, ...summary } = await list(portfolio, "CNY");
  expect(flows.map((flow) => [flow.date, flow.place, flow.amount, flow.source])).toEqual([
    ["2026-12-09", "币安", "-160000", "platform"],
    ["2026-12-09", "长桥", "800", "initial"],
    ["2026-12-08", "币安", "315000", "platform"],
    ["2026-12-07", "币安", "560000", "initial"],
  ]);
  const expected = { deposits: "315000", withdrawals: "-160000", net: "155000", count: 4 };
  expect(summary).toMatchObject(expected);
  const paged = await list(portfolio, "CNY", { page: 2, pageSize: 3 });
  expect(paged).toMatchObject({ ...expected, page: 2, pageCount: 2 });
  expect(paged.flows).toEqual(flows.slice(3));
  // 超出范围时返回最后一页。
  expect(await list(portfolio, "CNY", { page: 9, pageSize: 3 })).toEqual(paged);
});

test("改记为收益后，总览的收益和本金同步变化，改回来后恢复原样", async () => {
  const { portfolio, account } = await inferredDeposit();
  const { db, deps } = portfolio;
  const summary = async () => {
    const query = { currency: "USD", range: "all" } as const;
    const loaded = await getOverview(db, deps.findProvider, query);
    const overview = present(loaded, { hidden: false });
    if (overview.state === "empty") throw new Error("应该有数据");
    const { netFlow, gain, points } = overview.performance;
    const principal = points.map((point) => point.principal);
    return { netFlow, gain, principal, total: overview.total.gain };
  };
  const original = {
    netFlow: "80",
    gain: "0",
    principal: ["1000", "1000", "1050", "1080", "1080"],
    total: "0",
  };
  expect(await summary()).toEqual(original);
  await correctCashFlow(deps, { accountId: account.id, date: "2026-12-08" }, "income");
  expect(await summary()).toEqual({
    netFlow: "30",
    gain: "50",
    principal: ["1000", "1000", "1000", "1030", "1030"],
    total: "50",
  });
  expect(await list(portfolio)).toMatchObject({ flows: [{}, { category: "income" }, {}] });
  expect((await list(portfolio)).net).toBe("30");

  // 只重算当天的结果，和从头重算一致。
  const rows = () =>
    db
      .select({ date: dailyValues.date, gain: dailyValues.gain, value: dailyValues.value })
      .from(dailyValues)
      .orderBy(dailyValues.date, dailyValues.currency, dailyValues.instrumentId);
  const partial = await rows();
  await account.recompute();
  expect(await rows()).toEqual(partial);

  await correctCashFlow(deps, { accountId: account.id, date: "2026-12-08" }, "transfer");
  expect(await summary()).toEqual(original);
});

test("平台记录也可以更正，跨零点到账的按归入的那天重算", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const { db, deps } = portfolio;
  const account = await portfolio.connect("币安", "recorded");
  await account.hold(at("2026-12-08"), [holding(usd, "1000")]);
  await account.record(at("2026-12-08", "23:50"), usd, "300");
  await account.hold(at("2026-12-09"), [holding(usd, "1300")]);
  await account.recompute();
  const performance = async () => {
    const { netFlow, existing, gain } = (await getPerformance(db, "USD"))!;
    return { netFlow, existing, gain };
  };
  expect(await performance()).toEqual({ netFlow: "300", existing: "0", gain: "0" });
  const [record] = await db.select().from(cashFlows).where(eq(cashFlows.source, "platform"));
  const target = { id: record!.id };
  await correctCashFlow(deps, target, "income");
  expect(await performance()).toEqual({ netFlow: "0", existing: "0", gain: "300" });
  await correctCashFlow(deps, target, "existing");
  expect(await performance()).toEqual({ netFlow: "0", existing: "300", gain: "0" });
  expect((await list(portfolio)).net).toBe("0");
  await account.recompute();
  expect(await performance()).toEqual({ netFlow: "0", existing: "300", gain: "0" });
  await correctCashFlow(deps, target, "transfer");
  expect(await performance()).toEqual({ netFlow: "300", existing: "0", gain: "0" });
});

test("接入时的持仓不算投入，可以改成投入，但不能算收益", async () => {
  const { portfolio, account } = await inferredDeposit();
  const target = { accountId: account.id, date: "2026-12-06" };
  const initial = async () => {
    const { flows, net } = await list(portfolio);
    return { category: flows.at(-1)!.category, net };
  };
  expect(await initial()).toEqual({ category: "existing", net: "80" });
  await correctCashFlow(portfolio.deps, target, "transfer");
  await account.recompute();
  expect(await initial()).toEqual({ category: "transfer", net: "1080" });
  await expect(correctCashFlow(portfolio.deps, target, "income")).rejects.toThrow("不能算作收益");
  const missing = { accountId: account.id, date: "2026-12-07" };
  await expect(correctCashFlow(portfolio.deps, missing, "income")).rejects.toThrow("没有找到");
});

test("归类过、但重算后不再有变化的记录不显示", async () => {
  const { portfolio, account } = await inferredDeposit();
  await correctCashFlow(portfolio.deps, { accountId: account.id, date: "2026-12-08" }, "income");
  await account.hold(at("2026-12-08", "13:00"), [holding(usd, "1000")]);
  await account.recompute();
  const kept = await portfolio.db.select().from(cashFlows).where(eq(cashFlows.date, "2026-12-08"));
  expect(kept).toMatchObject([{ amount: "0", category: "income" }]);
  const { flows } = await list(portfolio);
  expect(flows.map((flow) => flow.date)).toEqual(["2026-12-09", "2026-12-06"]);
});

test("不记录出入金的账户，划转不算投入也不算收益，投入以手动录入的为准", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const { db, deps } = portfolio;
  const off = { recordCashFlows: false };
  const exchange = await portfolio.connect("币安", "recorded", off);
  const wallet = await portfolio.connect("钱包", "inferred", off);
  await exchange.hold(at("2026-12-07"), [holding(usd, "1000")]);
  await wallet.hold(at("2026-12-07"), [holding(usd, "100")]);
  // 从币安转 300 到钱包，手续费 1 美元。
  await exchange.record(at("2026-12-08", "09:00"), usd, "-300");
  await exchange.hold(at("2026-12-08"), [holding(usd, "700")]);
  await wallet.hold(at("2026-12-08"), [holding(usd, "399")]);
  await db.insert(contributions).values({ date: "2026-01-01", amount: "900", currency: "USD" });
  const recompute = async () => {
    await exchange.recompute();
    await wallet.recompute();
  };
  const read = async () => {
    const query = { currency: "USD", range: "all" } as const;
    const overview = present(await getOverview(db, deps.findProvider, query), { hidden: false });
    if (overview.state === "empty") throw new Error("应该有数据");
    const { performance, invested } = overview;
    return {
      netFlow: performance.netFlow,
      gain: performance.gain,
      invested: invested.invested,
      total: invested.gain,
      flows: (await list(portfolio)).flows.map(({ source, amount }) => [source, amount]),
    };
  };
  await recompute();
  const manualOnly = {
    netFlow: "0",
    gain: "0",
    invested: "900",
    total: "199",
    flows: [["manual", "900"]],
  };
  expect(await read()).toEqual(manualOnly);

  // 打开后恢复自动识别，再关掉时，更正成投入的也不算。
  await db.update(accounts).set({ recordCashFlows: true });
  await recompute();
  expect(await read()).toMatchObject({ netFlow: "-1", invested: "899" });
  await correctCashFlow(deps, { accountId: wallet.id, date: "2026-12-07" }, "transfer");
  expect(await read()).toMatchObject({ invested: "999" });
  await db.update(accounts).set(off);
  await recompute();
  expect(await read()).toEqual(manualOnly);
  await db.update(accounts).set({ recordCashFlows: true });
  await recompute();
  expect(await read()).toMatchObject({ invested: "999" });
});

test("和后台重算同时进行时不会互相卡住", async () => {
  const { portfolio, account } = await inferredDeposit();
  const { deps } = portfolio;
  for (const category of ["income", "transfer", "income"] as const) {
    await Promise.all([
      account.recompute(),
      correctCashFlow(deps, { accountId: account.id, date: "2026-12-08" }, category),
      account.recompute(),
      correctCashFlow(deps, { accountId: account.id, date: "2026-12-09" }, category),
    ]);
  }
  expect((await list(portfolio)).net).toBe("0");
});
