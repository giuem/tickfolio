import { eq } from "drizzle-orm";
import { expect, test } from "vite-plus/test";
import { addDays, eachDay } from "../calendar";
import { backfills, cashFlows, fxRates, instruments, splits } from "../db/schema";
import { Decimal } from "../decimal";
import type { InstrumentRef, ProviderPosition } from "../providers/types";
import { DISPLAY_CURRENCIES, type DisplayCurrency } from "./calculate";
import { DIMENSIONS } from "./dimensions";
import { getHoldings, withoutQuantities } from "./holdings";
import { getOverview } from "./overview";
import { getPerformance } from "./performance";
import { present } from "./present";
import { RANGES } from "./ranges";
import { at, coin, createPortfolio, holding, stock, usd } from "./testing";

const apple = stock("AAPL", "苹果");
const tesla = stock("TSLA", "特斯拉");
const tencent = stock("00700", "腾讯控股", "HK");
const bitcoin = coin("BTC");
const ether = coin("ETH");
const usdc = coin("USDC");
const unknown = coin("MYSTERY");
const hkd: InstrumentRef = { kind: "cash", symbol: "HKD", name: "港元现金", currency: "HKD" };
const wealth: InstrumentRef = {
  kind: "other",
  symbol: "银行理财",
  name: "银行理财",
  currency: "CNY",
};
const inPool = (position: ProviderPosition, key: string): ProviderPosition => ({
  ...position,
  group: { key, name: key },
});

type Portfolio = Awaited<ReturnType<typeof createPortfolio>>;
const read = ({ db }: Portfolio, currency: DisplayCurrency = "USD") =>
  db.transaction((tx) => getHoldings(tx, currency));
/** 金额转成字符串，便于比较。 */
const readText = async (portfolio: Portfolio) => present(await read(portfolio), { hidden: false });
const sum = <T>(items: readonly T[], pick: (item: T) => Decimal) =>
  items.reduce((total, item) => total.plus(pick(item)), new Decimal(0)).toString();

test("总览、持仓和各分组的合计完全一致", async () => {
  const today = "2026-12-10";
  const portfolio = await createPortfolio(today);
  const { db, deps, connect, setPrices } = portfolio;
  // 固定种子的随机数，失败时可以重现。
  let seed = 20261224;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const amount = (scale: number, digits = 7) => (random() * scale).toFixed(digits);
  const days = eachDay("2026-11-05", today);

  const broker = await connect("长桥");
  const exchange = await connect("币安", "recorded");
  const wallet = await connect("钱包");
  for (const [index, day] of days.entries()) {
    // 最后一天所有账户都有交易。
    if (index > 0 && day !== today && random() < 0.4) continue;
    await broker.hold(at(day), [
      holding(apple, amount(50)),
      holding(tencent, amount(300)),
      holding(hkd, amount(90000, 2)),
      holding(usd, `-${amount(5000, 2)}`),
      { instrument: wealth, amount: new Decimal(amount(20000, 2)), amountCurrency: "CNY" },
      // 中途清仓。
      ...(index < 20 ? [holding(tesla, amount(20))] : []),
    ]);
    if (index < 5) continue;
    if (random() < 0.5) await exchange.record(at(day, "09:00"), bitcoin, amount(0.1));
    await exchange.hold(at(day), [
      holding(bitcoin, amount(0.5)),
      holding(usdc, amount(9000)),
      ...(day === today ? [] : [holding(ether, amount(3))]),
    ]);
    await wallet.hold(at(day), [
      holding(usdc, amount(3000)),
      holding(unknown, amount(100)),
      inPool(holding(ether, amount(5)), "Aave V3"),
      inPool(holding(usdc, `-${amount(8000)}`), "Aave V3"),
      // 同一代币既有存款又有借款。
      inPool(holding(usdc, amount(1000)), "Aave V3"),
      inPool(holding(ether, amount(2)), "Uniswap V3"),
      inPool(holding(usdc, amount(4000)), "Uniswap V3"),
      // 中途退出。
      ...(index < 20 ? [inPool(holding(ether, amount(3)), "Lido")] : []),
    ]);
  }
  for (const [instrument, base] of [
    [apple, 200],
    [tesla, 300],
    [tencent, 480],
    [bitcoin, 90000],
    [ether, 3000],
    [usdc, 1],
  ] as const) {
    await setPrices(
      instrument,
      Object.fromEntries(days.map((day) => [day, (base * (0.9 + random() / 5)).toFixed(5)])),
    );
  }
  await db.insert(fxRates).values(
    days.flatMap((date) => [
      { date, currency: "CNY", perUsd: (6.8 + random() / 2).toFixed(4), source: "test" },
      { date, currency: "HKD", perUsd: (7.75 + random() / 10).toFixed(4), source: "test" },
    ]),
  );
  for (const account of [broker, exchange, wallet]) await account.recompute();

  for (const currency of DISPLAY_CURRENCIES) {
    const { total, assets, groups, leftover } = await read(portfolio, currency);
    const all = (await getPerformance(db, currency))!;
    expect(total.value.toString()).toBe(all.closing);
    expect(total.gain.toString()).toBe(all.gain);
    expect(total.dayGain.toString()).toBe(all.points.at(-1)!.gain);
    // 用例里确实有清仓的资产和差额，下面的相等才有意义。
    expect(leftover.cleared.names.toSorted()).toEqual(["ETH", "Lido", "特斯拉"]);
    expect(sum(leftover.unassigned, (part) => part.gain)).not.toBe("0");

    for (const field of ["category", "account"] as const) {
      expect(groups[field].length).toBeGreaterThan(2);
      expect(sum(groups[field], (group) => group.value)).toBe(all.closing);
      for (const key of ["dayGain", "gain"] as const) {
        const grouped = [...groups[field], leftover.total];
        expect(sum(grouped, (group) => group[key])).toBe(total[key].toString());
      }
      for (const group of groups[field]) {
        const members = assets.filter((asset) => asset[field] === group.key);
        for (const key of ["value", "dayGain", "gain"] as const) {
          expect(sum(members, (asset) => asset[key])).toBe(group[key].toString());
        }
      }
    }

    for (const range of RANGES) {
      const overview = await getOverview(db, deps.findProvider, { currency, range });
      if (overview.state === "empty") throw new Error("应该有数据");
      expect(overview.total).toEqual(total);
      expect(overview.performance.closing.toString()).toBe(all.closing);
      const { opening, netFlow, existing, gain } = overview.performance;
      expect(Decimal.sum(opening, netFlow, existing, gain).toString()).toBe(all.closing);
      const { gainers, losers, others, unassigned } = overview.attribution;
      const listed = [...gainers, ...losers].map((item) => item.gain);
      expect(
        Decimal.sum(...listed, others.gain, ...unassigned.map((part) => part.gain)).toString(),
      ).toBe(gain.toString());
      for (const field of DIMENSIONS) {
        for (const [index, { label, share }] of groups[field].entries()) {
          const series = overview.allocation[field][index]!;
          expect(series.label).toBe(label);
          expect(Number(series.shares.at(-1))).toBeCloseTo(Number(share), 3);
        }
      }
      const { invested } = overview;
      expect(Decimal.sum(invested.invested, invested.existing, invested.gain).toString()).toBe(
        all.closing,
      );
      for (const field of DIMENSIONS) {
        expect(sum(overview.groups[field], (group) => group.value)).toBe(all.closing);
      }
    }
  }
});

test("今日涨跌只算昨天就持有的部分，几个账户里的同一资产合并", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const [first, second] = [await portfolio.connect("甲"), await portfolio.connect("乙")];
  await first.hold(at("2026-12-08"), [holding(apple, "10"), holding(usd, "5000")]);
  await second.hold(at("2026-12-08"), [holding(apple, "30")]);
  // 今天用 1000 美元加仓，并新买入特斯拉。
  await first.hold(at("2026-12-10"), [
    holding(apple, "20"),
    holding(tesla, "5"),
    holding(usd, "2400"),
  ]);
  await portfolio.setPrices(apple, { "2026-12-09": "100", "2026-12-10": "110" });
  await portfolio.setPrices(tesla, { "2026-12-10": "300" });
  await first.recompute();
  await second.recompute();
  const { assets, merged, movers, total } = await readText(portfolio);
  expect(assets.map(({ name, accountName, dayRate }) => [name, accountName, dayRate])).toEqual([
    ["苹果", "乙", "0.1"],
    ["美元现金", "甲", "0"],
    ["苹果", "甲", "0.1"],
    ["特斯拉", "甲", null],
  ]);
  expect(movers).toEqual([{ name: "苹果", dayGain: "400", dayRate: "0.1" }]);
  // 按类别看时，几个账户里的同一资产合并成一行。
  expect(
    merged.map(({ name, accountName, quantity, value, dayRate, gain }) => ({
      name,
      accountName,
      quantity,
      value,
      dayRate,
      gain,
    })),
  ).toEqual([
    // 从 12 月 9 日的 100 涨到 110，昨天持有 40 股。
    {
      name: "苹果",
      accountName: "乙、甲",
      quantity: "50",
      value: "5500",
      dayRate: "0.1",
      gain: "400",
    },
    {
      name: "美元现金",
      accountName: "甲",
      quantity: "2400",
      value: "2400",
      dayRate: "0",
      gain: "0",
    },
    { name: "特斯拉", accountName: "甲", quantity: "5", value: "1500", dayRate: null, gain: "0" },
  ]);
  expect(total.dayRate).toBe("0.044444");
});

test("说明没有价格、沿用旧价格和只填了金额的资产", async () => {
  // 12 月 14 日是周一，上一个交易日是 11 日周五。
  const portfolio = await createPortfolio("2026-12-14");
  const account = await portfolio.connect("手动录入");
  await account.hold(at("2026-12-07"), [
    holding(apple, "1"),
    holding(tesla, "1"),
    holding(bitcoin, "1"),
    holding(unknown, "5"),
    { instrument: wealth, amount: new Decimal("7000"), amountCurrency: "CNY" },
  ]);
  await portfolio.setPrices(apple, { "2026-12-11": "200" });
  await portfolio.setPrices(tesla, { "2026-12-10": "300" });
  await portfolio.setPrices(bitcoin, { "2026-12-12": "90000" });
  await account.recompute();
  const { assets } = await readText(portfolio);
  const notes = assets.map(({ name, symbol, value, note }) => [name, symbol, value, note]);
  expect(notes).toEqual([
    ["BTC", null, "90000", { kind: "old", day: "2026-12-12" }],
    ["银行理财", null, "1000", { kind: "amount_only" }],
    ["特斯拉", "TSLA", "300", { kind: "old", day: "2026-12-10" }],
    ["苹果", "AAPL", "200", null],
    ["MYSTERY", null, "0", { kind: "missing" }],
  ]);
});

test("给出数量和单价，拆股后按新的数量，隐藏金额时去掉数量", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const account = await portfolio.connect("甲");
  await account.hold(at("2026-12-08"), [
    holding(apple, "12.345"),
    holding(hkd, "500"),
    holding(unknown, "7"),
    { instrument: wealth, amount: new Decimal("7000"), amountCurrency: "CNY" },
    inPool(holding(ether, "2"), "Aave V3"),
    inPool(holding(usdc, "-1500.5"), "Aave V3"),
  ]);
  await portfolio.setPrices(apple, { "2026-12-08": "400", "2026-12-10": "101.5" });
  await portfolio.setPrices(ether, { "2026-12-10": "3000" });
  await portfolio.setPrices(usdc, { "2026-12-10": "1" });
  const [row] = await portfolio.db.select().from(instruments).where(eq(instruments.symbol, "AAPL"));
  await portfolio.db
    .insert(splits)
    .values({ instrumentId: row!.id, effectiveAt: at("2026-12-09", "22:30"), ratio: "4" });
  await account.recompute();

  const holdings = await read(portfolio);
  const { assets } = present(holdings, { hidden: false });
  const units = Object.fromEntries(
    assets.map(({ name, quantity, price }) => [name, [quantity, price]]),
  );
  expect(units).toEqual({
    苹果: ["49.38", { value: "101.5", currency: "USD" }],
    港元现金: ["500", null],
    MYSTERY: ["7", null],
    银行理财: [null, null],
    "Aave V3": [null, null],
  });
  expect(assets.find(({ name }) => name === "苹果")!.value).toBe("5012.07");
  expect(assets.find(({ name }) => name === "Aave V3")!.legs).toMatchObject([
    { symbol: "ETH", quantity: "2", price: { value: "3000", currency: "USD" } },
    { symbol: "USDC", quantity: "-1500.5", price: { value: "1", currency: "USD" } },
  ]);

  const hidden = present(withoutQuantities(holdings), { hidden: true });
  expect(hidden.assets.flatMap((asset) => [asset, ...asset.legs]).map((x) => x.quantity)).toEqual(
    Array(7).fill(null),
  );
});

test("不到 1 美元的算小额资产，没有价格的和存借相抵的仓位不算", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const account = await portfolio.connect("钱包");
  await account.hold(at("2026-12-10"), [
    holding(ether, "0.0003"),
    holding(usdc, "1"),
    // 不到 1 美元，但超过 1 港元。
    holding(hkd, "7"),
    holding(unknown, "5"),
    inPool(holding(usdc, "900"), "Aave V3"),
    inPool(holding(usdc, "-899.5"), "Aave V3"),
    inPool(holding(usdc, "0.2"), "Lido"),
  ]);
  await portfolio.setPrices(ether, { "2026-12-10": "3000" });
  await portfolio.setPrices(usdc, { "2026-12-10": "1" });
  await account.recompute();
  for (const currency of DISPLAY_CURRENCIES) {
    const { assets, dust } = await read(portfolio, currency);
    const small = assets.filter((asset) => asset.isDust);
    expect(small.map(({ name }) => name).toSorted()).toEqual(["ETH", "Lido", "港元现金"]);
    expect(dust.assets.count).toBe(3);
    expect(dust.assets.value.toString()).toBe(sum(small, (asset) => asset.value));
  }
});

test("DeFi 仓位合成一行，列出代币和负债，不和钱包里的同一代币混在一起", async () => {
  const portfolio = await createPortfolio("2026-12-09");
  const account = await portfolio.connect("钱包");
  const positions = [
    holding(usdc, "500"),
    inPool(holding(ether, "6"), "Aave V3"),
    inPool(holding(usdc, "-5000"), "Aave V3"),
    inPool(holding(unknown, "9"), "Aave V3"),
  ];
  await account.hold(at("2026-12-08"), positions);
  await portfolio.setPrices(ether, { "2026-12-08": "3000", "2026-12-09": "3100" });
  await portfolio.setPrices(usdc, { "2026-12-08": "1" });
  await account.recompute();
  const { assets, groups } = await readText(portfolio);
  expect(assets).toMatchObject([
    {
      name: "Aave V3",
      symbol: null,
      category: "DeFi",
      legs: [
        { symbol: "ETH", value: "18600" },
        { symbol: "MYSTERY", value: null },
        { symbol: "USDC", value: "-5000" },
      ],
      value: "13600",
      dayGain: "600",
      // 昨天的净值是 13000。
      dayRate: "0.046154",
    },
    { name: "USDC", category: "稳定币", value: "500", legs: [] },
  ]);
  expect(groups.category.map(({ label, value }) => `${label} ${value}`)).toEqual([
    "DeFi 13600",
    "稳定币 500",
  ]);
});

test("同一代币在钱包里持有、又在 DeFi 仓位里借入时，涨跌分别计算", async () => {
  const portfolio = await createPortfolio("2026-12-09");
  const account = await portfolio.connect("钱包");
  await account.hold(at("2026-12-08"), [
    holding(ether, "2"),
    inPool(holding(usdc, "9000"), "Aave V3"),
    inPool(holding(ether, "-1"), "Aave V3"),
  ]);
  await portfolio.setPrices(ether, { "2026-12-08": "3000", "2026-12-09": "3300" });
  await portfolio.setPrices(usdc, { "2026-12-08": "1" });
  await account.recompute();
  expect((await readText(portfolio)).assets).toMatchObject([
    { name: "ETH", value: "6600", dayGain: "600", dayRate: "0.1", gain: "600" },
    { name: "Aave V3", value: "5700", dayGain: "-300", dayRate: "-0.05", gain: "-300" },
  ]);
});

test("同一个仓位里同一代币的存款和借款不抵消", async () => {
  const portfolio = await createPortfolio("2026-12-09");
  const account = await portfolio.connect("钱包");
  await account.hold(at("2026-12-08"), [
    inPool(holding(ether, "2"), "Aave V3"),
    inPool(holding(ether, "-1"), "Aave V3"),
    inPool(holding(ether, "1"), "Aave V3"),
    // 普通持仓分布在几个子账户里，正负相抵后什么都不剩。
    holding(bitcoin, "3"),
    holding(bitcoin, "-3"),
  ]);
  await portfolio.setPrices(ether, { "2026-12-08": "3000", "2026-12-09": "3300" });
  await account.recompute();
  const legs = [
    { symbol: "ETH", value: "9900" },
    { symbol: "ETH", value: "-3300" },
  ];
  expect((await readText(portfolio)).assets).toMatchObject([
    { name: "Aave V3", value: "6600", legs, dayGain: "600", dayRate: "0.1" },
  ]);
});

test("把资产存入 DeFi 仓位不算出入金，gas 费算亏损，仓位的收益从存入时算起", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const account = await portfolio.connect("钱包");
  await account.hold(at("2026-12-08"), [holding(ether, "3")]);
  await account.hold(at("2026-12-10"), [
    holding(ether, "1.999"),
    inPool(holding(ether, "1"), "Aave V3"),
  ]);
  await portfolio.setPrices(ether, {
    "2026-12-08": "3000",
    "2026-12-09": "3100",
    "2026-12-10": "3200",
  });
  await account.recompute();
  const { assets, leftover, total } = await readText(portfolio);
  expect(assets).toMatchObject([
    { name: "ETH", value: "6396.8", dayGain: "300", gain: "600" },
    { name: "Aave V3", value: "3200", dayGain: "0", dayRate: null, gain: "0" },
  ]);
  expect(leftover.unassigned.find(({ gain }) => gain !== "0")).toMatchObject({
    label: "买卖价差和其他",
    gain: "-3.2",
  });
  expect(total.gain).toBe("596.8");
  const flows = await portfolio.db.select().from(cashFlows);
  expect(flows.map(({ source, amount }) => [source, amount])).toEqual([["initial", "9000"]]);
});

test("还清借款后收益留在仓位里，退出的仓位用仓位的名称", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const account = await portfolio.connect("钱包");
  await account.hold(at("2026-12-08"), [
    holding(bitcoin, "0.1"),
    // 改过名的用最近的名称。
    { ...holding(ether, "10"), group: { key: "Aave V3", name: "Aave" } },
    inPool(holding(bitcoin, "-0.1"), "Aave V3"),
    inPool(holding(ether, "1"), "Lido"),
  ]);
  await account.hold(at("2026-12-10"), [
    holding(ether, "1"),
    inPool(holding(ether, "10"), "Aave V3"),
  ]);
  await portfolio.setPrices(ether, { "2026-12-08": "3000", "2026-12-09": "3010" });
  await portfolio.setPrices(bitcoin, { "2026-12-08": "90000", "2026-12-09": "92000" });
  await account.recompute();
  const { assets, leftover, movers } = await readText(portfolio);
  expect(assets).toMatchObject([
    // ETH 赚 100，借入的 BTC 亏 200。
    { name: "Aave V3", gain: "-100", legs: [{ symbol: "ETH", value: "30100" }] },
    { name: "ETH", gain: "0" },
  ]);
  expect(leftover.cleared).toMatchObject({ gain: "210", names: ["BTC", "Lido"] });
  expect(movers).toEqual([]);
});

test("刚过零点时，等所有账户都算到新的一天才换日期", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const [first, second, emptied] = [
    await portfolio.connect("甲"),
    await portfolio.connect("乙"),
    await portfolio.connect("丙"),
  ];
  for (const account of [first, second, emptied]) {
    await account.hold(at("2026-12-07"), [holding(usd, "100")]);
  }
  await emptied.hold(at("2026-12-08"), []);
  await emptied.recompute();
  await first.recompute();
  await second.recompute({ from: "0001-01-01", to: "2026-12-09" });
  expect(await read(portfolio)).toMatchObject({ through: "2026-12-09", total: { share: "1" } });
  expect((await getPerformance(portfolio.db, "USD"))!.closing).toBe("200");
  await second.recompute({ from: "2026-12-10" });
  expect((await read(portfolio)).through).toBe("2026-12-10");
});

test("期初那天什么都没有持有时，后来的入金不算期初", async () => {
  const today = "2026-12-10";
  const portfolio = await createPortfolio(today);
  const account = await portfolio.connect("甲");
  await account.hold(at("2026-12-01"), [holding(usd, "100")]);
  await account.hold(at("2026-12-02"), []);
  await account.hold(at("2026-12-08"), [holding(usd, "300")]);
  await account.recompute();
  const week = (await getPerformance(portfolio.db, "USD", addDays(today, -7)))!;
  expect(week).toMatchObject({ opening: "0", netFlow: "300", gain: "0", closing: "300" });
});

test("没有数据时返回空列表", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  expect(await read(portfolio)).toMatchObject({ since: null, assets: [], movers: [] });
  const query = { currency: "USD", range: "all" } as const;
  const load = () => getOverview(portfolio.db, portfolio.deps.findProvider, query);
  expect(await load()).toMatchObject({ state: "empty", connected: false });
  // 有账户但所有资产都没有价格。
  const account = await portfolio.connect("手动录入");
  await account.hold(at("2026-12-10"), [holding(unknown, "5")]);
  await account.recompute();
  expect(await load()).toMatchObject({ state: "empty", connected: true });
  expect((await read(portfolio)).assets).toMatchObject([{ note: { kind: "missing" } }]);
});

test("从零开始的账户，第一笔入金算投入，不算期初，之前的数据也不算缺", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const { db, deps, connect } = portfolio;
  const older = await connect("长桥", "recorded");
  const newer = await connect("IBKR", "recorded");
  await db.insert(backfills).values({ accountId: older.id, since: "2026-12-01" });
  // 入金 1000，当天换汇少了 2。
  await older.record(at("2026-12-07", "10:00"), usd, "1000");
  await older.hold(at("2026-12-07"), [holding(usd, "998")]);
  await newer.record(at("2026-12-09", "10:00"), usd, "500");
  await newer.hold(at("2026-12-09"), [holding(usd, "500")]);
  await newer.hold(at("2026-12-10"), [holding(usd, "510")]);
  await older.recompute();
  await newer.recompute();
  const load = async () => {
    const query = { currency: "USD", range: "all" } as const;
    const overview = present(await getOverview(db, deps.findProvider, query), { hidden: false });
    if (overview.state !== "ready") throw new Error("没有数据");
    return overview;
  };
  const { performance, invested, total } = await load();
  expect(performance).toMatchObject({
    opening: "0",
    netFlow: "1500",
    existing: "0",
    gain: "8",
    closing: "1508",
    incompleteBefore: null,
  });
  expect(performance.points.slice(0, 2)).toMatchObject([
    { date: "2026-12-06", value: "0", principal: "0" },
    { date: "2026-12-07", value: "998", principal: "1000", gain: "-2" },
  ]);
  expect(invested).toMatchObject({ invested: "1500", existing: "0", gain: "8", uncovered: [] });
  expect(total.gain).toBe("8");

  // 接入时已经有资产的账户，以前的数据确实缺了。
  const wallet = await connect("钱包");
  await wallet.hold(at("2026-12-10"), [holding(usd, "100")]);
  await wallet.recompute();
  expect((await load()).performance).toMatchObject({
    opening: "0",
    existing: "100",
    incompleteBefore: "2026-12-10",
  });
});

test("按币种和资产看分布，稳定币算美元，仓位里的代币算进同一资产", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const [broker, wallet] = [await portfolio.connect("长桥"), await portfolio.connect("钱包")];
  await broker.hold(at("2026-12-10"), [
    holding(apple, "10"),
    holding(tencent, "39"),
    holding(hkd, "780"),
    holding(usd, "50"),
  ]);
  await wallet.hold(at("2026-12-10"), [
    holding(ether, "2"),
    holding(usdc, "300"),
    inPool(holding(ether, "1"), "Aave V3"),
    inPool(holding(usdc, "-200"), "Aave V3"),
    ...["A", "B"].map((symbol) => holding(coin(symbol), "1")),
  ]);
  await portfolio.setPrices(apple, { "2026-12-10": "200" });
  await portfolio.setPrices(tencent, { "2026-12-10": "100" });
  await portfolio.setPrices(ether, { "2026-12-10": "3000" });
  await portfolio.setPrices(usdc, { "2026-12-10": "1" });
  await portfolio.setPrices(coin("A"), { "2026-12-10": "30" });
  await portfolio.setPrices(coin("B"), { "2026-12-10": "20" });
  await broker.recompute();
  await wallet.recompute();
  const { groups } = await readText(portfolio);
  const text = (field: "currency" | "asset") =>
    groups[field].map(({ label, value }) => `${label} ${value}`);
  expect(text("currency")).toEqual(["加密货币 9050", "美元 2150", "港元 600"]);
  expect(text("asset")).toEqual([
    "ETH 9000",
    "苹果 2000",
    "腾讯控股 500",
    // 存着 300，借了 200。港元现金也是 100，次序不固定。
    expect.stringMatching(/ 100$/),
    expect.stringMatching(/ 100$/),
    "美元现金 50",
    "其他 50",
  ]);
});

test("未实现盈亏按平台的成本算，拆股后总成本不变，有一处没有成本时不显示", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const [first, second] = [await portfolio.connect("甲"), await portfolio.connect("乙")];
  const withCost = (instrument: InstrumentRef, quantity: string, unitCost: string) => ({
    ...holding(instrument, quantity),
    unitCost: new Decimal(unitCost),
  });
  await first.hold(at("2026-12-08"), [
    withCost(apple, "10", "300"),
    withCost(tencent, "78", "90"),
    withCost(tesla, "-2", "250"),
    withCost(bitcoin, "1", "-5"),
    holding(ether, "1"),
  ]);
  await second.hold(at("2026-12-08"), [withCost(apple, "10", "500"), holding(tencent, "1")]);
  await portfolio.setPrices(apple, { "2026-12-08": "400", "2026-12-10": "110" });
  await portfolio.setPrices(tencent, { "2026-12-10": "100" });
  await portfolio.setPrices(tesla, { "2026-12-10": "300" });
  await portfolio.setPrices(bitcoin, { "2026-12-10": "20" });
  await portfolio.setPrices(ether, { "2026-12-10": "3000" });
  const [row] = await portfolio.db.select().from(instruments).where(eq(instruments.symbol, "AAPL"));
  await portfolio.db
    .insert(splits)
    .values({ instrumentId: row!.id, effectiveAt: at("2026-12-09", "22:30"), ratio: "4" });
  await first.recompute();
  await second.recompute();
  const { merged, assets } = await readText(portfolio);
  const of = (rows: typeof assets, name: string, account = "甲") =>
    rows.find((asset) => asset.name === name && asset.accountName.includes(account))!.unrealized;
  // 成本 3000 + 5000，现在 80 股，每股 110。
  expect(of(merged, "苹果")).toEqual({
    gain: "800",
    rate: "0.1",
    unitCost: { value: "100", currency: "USD" },
  });
  expect(of(assets, "苹果")).toMatchObject({ gain: "1400", unitCost: { value: "75" } });
  // 780 港元。
  expect(of(assets, "腾讯控股")).toMatchObject({ gain: "100", rate: "0.111111" });
  expect(of(merged, "腾讯控股")).toBeNull();
  // 250 卖空，涨到 300，亏 100。
  expect(of(assets, "特斯拉")).toMatchObject({ gain: "-100", rate: "-0.2" });
  // 摊薄成本是负数，比例没有意义。
  expect(of(assets, "BTC")).toMatchObject({ gain: "25", rate: null });
  expect(of(assets, "ETH")).toBeNull();
});
