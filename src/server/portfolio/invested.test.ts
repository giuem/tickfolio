import { expect, test } from "vite-plus/test";
import { contributions, fxRates } from "../db/schema";
import { Decimal } from "../decimal";
import { manual } from "../providers/manual";
import { correctCashFlow, getCashFlows } from "./cash-flows";
import { DISPLAY_CURRENCIES, type DisplayCurrency } from "./calculate";
import { getOverview } from "./overview";
import { present } from "./present";
import type { FilterSearch } from "../../ui/account-filter";
import { deleteTag, listTags, saveTag, setAccountTags } from "./tags";
import { at, coin, createPortfolio, holding, stock, usd } from "./testing";

const bitcoin = coin("BTC");
const apple = stock("AAPL", "苹果");
type Portfolio = Awaited<ReturnType<typeof createPortfolio>>;

async function overviewOf(
  { db, deps }: Portfolio,
  { currency = "USD", ...filter }: { currency?: DisplayCurrency } & FilterSearch = {},
) {
  const overview = await getOverview(db, deps.findProvider, { currency, range: "all", ...filter });
  if (overview.state === "empty") throw new Error("应该有数据");
  return present(overview, { hidden: false });
}

const flowsOf = async ({ db }: Portfolio, filter: FilterSearch = {}) =>
  present(
    await db.transaction((tx) =>
      getCashFlows(tx, { currency: "USD", page: 1, pageSize: 50, ...filter }),
    ),
    { hidden: false },
  );

async function createTag({ db }: Portfolio, name: string, accountIds: number[]) {
  expect(await saveTag(db, { name, color: "1", description: "", icon: null })).toBeUndefined();
  const all = await listTags(db);
  for (const accountId of accountIds) {
    const current = all.filter((tag) => tag.accountIds.includes(accountId));
    await setAccountTags(db, accountId, [...current.map((tag) => tag.name), name]);
  }
  return all.find((tag) => tag.name === name)!.id;
}

/** 币安 1 BTC，接入时 8 万，现在 9 万。长桥 100 股苹果，接入时 1 万，现在 1.1 万。 */
async function setup() {
  const portfolio = await createPortfolio("2026-12-10");
  const [binance, longbridge] = [
    await portfolio.connect("币安", "recorded"),
    await portfolio.connect("长桥"),
  ];
  await binance.hold(at("2026-12-08"), [holding(bitcoin, "1")]);
  await longbridge.hold(at("2026-12-09"), [holding(apple, "100")]);
  await portfolio.setPrices(bitcoin, { "2026-12-08": "80000", "2026-12-10": "90000" });
  await portfolio.setPrices(apple, { "2026-12-09": "100", "2026-12-10": "110" });
  await binance.recompute();
  await longbridge.recompute();
  const crypto = await createTag(portfolio, "加密货币", [binance.id]);
  const stocks = await createTag(portfolio, "美股", [longbridge.id]);
  return { portfolio, db: portfolio.db, binance, longbridge, crypto, stocks };
}

test("后来接入的账户不算净投入，单独列出，收益从接入时算起", async () => {
  const { portfolio } = await setup();
  const { performance, invested } = await overviewOf(portfolio);
  expect(performance).toMatchObject({
    opening: "80000",
    netFlow: "0",
    existing: "10000",
    gain: "11000",
    closing: "101000",
  });
  expect(invested).toMatchObject({
    invested: "0",
    existing: "90000",
    gain: "11000",
    uncovered: ["币安", "长桥"],
  });
});

test("按标签录入投入后，各标签和总数的收益从投入算起", async () => {
  const { portfolio, db, binance, crypto, stocks } = await setup();
  await db.insert(contributions).values([
    { date: "2026-03-01", amount: "350000", currency: "CNY", tagId: crypto },
    { date: "2026-06-01", amount: "-10000", currency: "USD", tagId: crypto },
  ]);
  // 接入后平台识别到的充值自动加上。
  await binance.record(at("2026-12-10", "09:00"), bitcoin, "0.1");
  await binance.hold(at("2026-12-10"), [holding(bitcoin, "1.1")]);
  await binance.recompute();

  const all = await overviewOf(portfolio);
  expect(all.invested).toMatchObject({
    // 5 万 − 1 万 + 自动识别的 0.9 万。
    invested: "49000",
    existing: "10000",
    value: "110000",
    gain: "51000",
    rate: "0.864407",
    uncovered: ["长桥"],
    tags: [
      { name: "加密货币", invested: "49000", existing: "0", value: "99000", gain: "50000" },
      { name: "美股", invested: "0", existing: "10000", value: "11000", gain: "1000" },
    ],
  });
  expect((await overviewOf(portfolio, { currency: "CNY", tag: crypto })).invested).toMatchObject({
    invested: "343000",
    gain: "350000",
  });

  const filtered = await overviewOf(portfolio, { tag: crypto });
  expect(filtered.filter.isActive).toBe(true);
  expect(filtered.total.value).toBe("99000");
  expect(filtered.performance).toMatchObject({ opening: "80000", closing: "99000" });
  expect(filtered.invested).toMatchObject({ invested: "49000", gain: "50000", uncovered: [] });
  expect(filtered.groups.account.map(({ label }) => label)).toEqual(["币安"]);

  const flows = await flowsOf(portfolio, { tag: crypto });
  expect(flows.net).toBe("49000");
  expect(flows.flows.map(({ source, place, amount }) => [source, place, amount])).toEqual([
    ["platform", "币安", "9000"],
    ["initial", "币安", "80000"],
    ["manual", "加密货币", "-10000"],
    ["manual", "加密货币", "50000"],
  ]);
  expect((await flowsOf(portfolio, { tag: stocks })).net).toBe("0");
  // 标签已经删除时，网址里的旧筛选不起作用。
  expect((await overviewOf(portfolio, { tag: 999 })).total.value).toBe("110000");
});

test("只补录接入以后的一笔时，接入时已有的资产仍是起点", async () => {
  const { portfolio, db, binance } = await setup();
  const row = { date: "2026-12-10", currency: "USD", accountId: binance.id };
  await db.insert(contributions).values({ ...row, amount: "500", coversPast: false });
  expect((await overviewOf(portfolio)).invested).toMatchObject({
    invested: "500",
    existing: "90000",
    gain: "10500",
  });
  await db.insert(contributions).values({ ...row, amount: "60000" });
  expect((await overviewOf(portfolio)).invested).toMatchObject({
    invested: "60500",
    existing: "10000",
    uncovered: ["长桥"],
  });
});

test("账户有几个标签时，每个标签都算上它，总数只算一次", async () => {
  const { portfolio, db, binance, longbridge } = await setup();
  const long = await createTag(portfolio, "长期", [binance.id, longbridge.id]);
  await db
    .insert(contributions)
    .values({ date: "2026-01-01", amount: "30000", currency: "USD", accountId: binance.id });
  const { invested } = await overviewOf(portfolio);
  expect(invested).toMatchObject({ invested: "30000", value: "101000" });
  expect(invested.tags.map((tag) => [tag.name, tag.invested, tag.value])).toEqual([
    ["加密货币", "30000", "90000"],
    ["美股", "0", "11000"],
    ["长期", "30000", "101000"],
  ]);
  expect((await flowsOf(portfolio, { tag: long })).net).toBe("30000");
});

test("不指定的投入只计入总数，不影响任何标签", async () => {
  const { portfolio, db, crypto } = await setup();
  const row = { date: "2026-01-01", currency: "USD" };
  await db.insert(contributions).values([
    { ...row, amount: "70000" },
    { ...row, amount: "-5000", date: "2026-02-01" },
    { ...row, amount: "20000", tagId: crypto },
  ]);
  const { invested } = await overviewOf(portfolio);
  // 当作所有账户以前的投入，所以接入时已有的都不再是起点。
  expect(invested).toMatchObject({
    invested: "85000",
    existing: "0",
    gain: "16000",
    uncovered: [],
    tags: [
      { name: "加密货币", invested: "20000", existing: "0" },
      { name: "美股", invested: "0", existing: "10000" },
    ],
  });
  const { net, flows } = await flowsOf(portfolio);
  expect(net).toBe("85000");
  const entered = flows.filter(({ source }) => source === "manual");
  expect(entered.map(({ place }) => place)).toEqual(["不指定", "加密货币", "不指定"]);
  expect((await flowsOf(portfolio, { tag: crypto })).net).toBe("20000");
});

test("标签和账户可以混着选几个，列出选中的标签和它们的下级", async () => {
  const { portfolio, db, binance, longbridge } = await setup();
  await setAccountTags(db, binance.id, ["加密货币/现货"]);
  const crypto = (await listTags(db)).find(({ name }) => name === "加密货币")!.id;
  const spot = (await listTags(db)).find(({ name }) => name === "加密货币/现货")!.id;
  const mixed = await overviewOf(portfolio, { tag: crypto, account: longbridge.id });
  expect(mixed.total.value).toBe("101000");
  expect(mixed.invested.tags.map(({ label, depth }) => [label, depth])).toEqual([
    ["加密货币", 0],
    ["现货", 1],
  ]);
  const deep = await overviewOf(portfolio, { tag: spot, account: longbridge.id });
  expect(deep.invested.tags.map(({ label, depth }) => [label, depth])).toEqual([
    ["加密货币/现货", 0],
  ]);
  const single = await overviewOf(portfolio, { account: longbridge.id });
  expect(single.total.value).toBe("11000");
  expect(single.invested.tags).toEqual([]);
});

test("标签上的投入，要它的账户全部选中才计入", async () => {
  const { portfolio, db, binance, longbridge } = await setup();
  const long = await createTag(portfolio, "长期", [binance.id, longbridge.id]);
  await db
    .insert(contributions)
    .values({ date: "2026-01-01", amount: "60000", currency: "USD", tagId: long });
  const byTag = await overviewOf(portfolio, { tag: long });
  const byAccounts = await overviewOf(portfolio, { account: `${binance.id},${longbridge.id}` });
  expect(byTag.invested).toMatchObject({ invested: "60000", gain: "41000", shared: [] });
  expect(byAccounts.invested).toMatchObject({ invested: "60000", gain: "41000", shared: [] });
  // 只选一个账户时分不出各有多少，从接入时算起，也不提示去录入。
  expect((await overviewOf(portfolio, { account: binance.id })).invested).toMatchObject({
    invested: "0",
    existing: "80000",
    gain: "10000",
    uncovered: [],
    shared: ["币安"],
  });
  expect((await flowsOf(portfolio, { account: binance.id })).net).toBe("0");
  expect((await flowsOf(portfolio, { account: `${binance.id},${longbridge.id}` })).net).toBe(
    "60000",
  );
});

test("标签下还没有账户时，投入先不计入", async () => {
  const { portfolio, db } = await setup();
  const empty = await createTag(portfolio, "基金", []);
  await db
    .insert(contributions)
    .values({ date: "2026-01-01", amount: "30000", currency: "USD", tagId: empty });
  expect((await overviewOf(portfolio)).invested.invested).toBe("0");
  const { net, flows } = await flowsOf(portfolio);
  expect(net).toBe("0");
  expect(flows.find(({ source }) => source === "manual")).toMatchObject({
    place: "基金",
    isCounted: false,
  });
});

test("手动录入的资产不算投入，改成投入后才算", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const deps = {
    ...portfolio.deps,
    findProvider: (id: string) => (id === manual.id ? manual : portfolio.deps.findProvider(id)),
  };
  portfolio.deps.findProvider = deps.findProvider;
  const account = await portfolio.connect("手动", manual.id);
  await account.hold(at("2026-12-08"), [holding(usd, "1000")]);
  await account.hold(at("2026-12-09"), [holding(usd, "6000")]);
  await account.recompute();
  const { performance, invested } = await overviewOf(portfolio);
  expect(performance).toMatchObject({ netFlow: "0", existing: "5000", gain: "0" });
  expect(invested).toMatchObject({ invested: "0", existing: "6000", gain: "0" });
  await correctCashFlow(deps, { accountId: account.id, date: "2026-12-09" }, "transfer");
  expect((await overviewOf(portfolio)).invested).toMatchObject({
    invested: "5000",
    existing: "1000",
    gain: "0",
  });
});

test("投入按录入那天的汇率换算，每种货币都满足投入 + 已有 + 收益 = 资产", async () => {
  const { portfolio, db, crypto } = await setup();
  await db
    .insert(fxRates)
    .values({ date: "2025-05-01", currency: "CNY", perUsd: "8", source: "test" });
  await db
    .insert(contributions)
    .values({ date: "2025-05-02", amount: "80000", currency: "CNY", tagId: crypto });
  for (const currency of DISPLAY_CURRENCIES) {
    const { invested, total } = await overviewOf(portfolio, { currency });
    const sum = Decimal.sum(invested.invested, invested.existing, invested.gain);
    expect(sum.toString()).toBe(total.value);
    if (currency === "USD") expect(invested.invested).toBe("10000");
    if (currency === "CNY") expect(invested.invested).toBe("80000");
  }
});

test("标签不能重名，还有投入时不能删除", async () => {
  const { portfolio, db, binance, crypto } = await setup();
  const values = { color: "3", icon: "bitcoin", description: "交易所和钱包" };
  expect(await saveTag(db, { ...values, name: "美股" })).toContain("同名");
  expect(await saveTag(db, { ...values, id: crypto, name: "美股" })).toContain("同名");
  expect(await saveTag(db, { ...values, id: 999, name: "没有" })).toContain("已经删除");
  expect(await saveTag(db, { ...values, id: crypto, name: "币圈" })).toBeUndefined();
  expect((await listTags(db))[0]).toMatchObject({
    ...values,
    id: crypto,
    name: "币圈",
    accountIds: [binance.id],
  });
  await db
    .insert(contributions)
    .values({ date: "2026-01-01", amount: "1", currency: "USD", tagId: crypto });
  expect(await deleteTag(db, crypto)).toContain("1 笔投入");
  await db.delete(contributions);
  expect(await deleteTag(db, crypto)).toBeUndefined();
  expect((await listTags(db)).map(({ name }) => name)).toEqual(["美股"]);
  expect((await overviewOf(portfolio)).total.value).toBe("101000");
});

test("设置账户的标签时，顺便新建还没有的，用得最少的颜色优先", async () => {
  const { db, binance, longbridge, crypto } = await setup();
  await setAccountTags(db, binance.id, ["长期", "加密货币", "稳健"]);
  const read = async () =>
    (await listTags(db)).map(({ name, color, accountIds }) => [name, color, accountIds]);
  expect(await read()).toEqual([
    ["加密货币", "1", [binance.id]],
    ["美股", "1", [longbridge.id]],
    ["长期", "2", [binance.id]],
    ["稳健", "3", [binance.id]],
  ]);
  // 去掉的标签仍然保留，其他账户不受影响。
  await setAccountTags(db, binance.id, []);
  expect((await listTags(db)).find(({ id }) => id === crypto)!.accountIds).toEqual([]);
  expect((await read())[1]).toEqual(["美股", "1", [longbridge.id]]);
});

test("上级标签包含下级的账户和投入，下级不包含上级的", async () => {
  const { portfolio, db, binance, longbridge } = await setup();
  await setAccountTags(db, binance.id, ["投资", "投资/加密货币/现货"]);
  await setAccountTags(db, longbridge.id, ["投资/美股"]);
  const find = async (name: string) => (await listTags(db)).find((tag) => tag.name === name)!;
  const [root, coins, spot, stocks] = [
    await find("投资"),
    await find("投资/加密货币"),
    await find("投资/加密货币/现货"),
    await find("投资/美股"),
  ];
  // 选了下级，就不再单独记录上级。
  expect(root).toMatchObject({ accountIds: [], scope: [binance.id, longbridge.id] });
  // 中间一级是自动新建的，自己没有账户。
  expect(coins).toMatchObject({ depth: 1, accountIds: [], scope: [binance.id] });

  const row = { date: "2026-01-01", currency: "USD" };
  await db.insert(contributions).values([
    { ...row, amount: "1000", tagId: root.id },
    { ...row, amount: "50000", tagId: spot.id },
    { ...row, amount: "7000", accountId: longbridge.id },
  ]);
  const { invested } = await overviewOf(portfolio);
  const rowsOf = (tags: typeof invested.tags) =>
    tags.map(({ label, depth, invested, value }) => [label, depth, invested, value]);
  expect(rowsOf(invested.tags)).toEqual([
    ["投资", 0, "58000", "101000"],
    ["加密货币", 1, "50000", "90000"],
    ["现货", 2, "50000", "90000"],
    ["美股", 1, "7000", "11000"],
  ]);

  // 筛选上级时，同一个账户只算一次，并列出各个下级。
  const filtered = await overviewOf(portfolio, { tag: root.id });
  expect(filtered.total.value).toBe("101000");
  expect(filtered.invested.invested).toBe("58000");
  expect(rowsOf(filtered.invested.tags)).toEqual([
    ["加密货币", 0, "50000", "90000"],
    ["现货", 1, "50000", "90000"],
    ["美股", 0, "7000", "11000"],
  ]);
  expect((await overviewOf(portfolio, { tag: stocks.id })).invested.tags).toEqual([]);
  expect((await flowsOf(portfolio, { tag: root.id })).net).toBe("58000");
  expect((await flowsOf(portfolio, { tag: coins.id })).net).toBe("50000");
});

test("下级默认跟随上级的图标和颜色，也可以单独设置", async () => {
  const { db, binance, crypto } = await setup();
  await setAccountTags(db, binance.id, ["加密货币/DeFi/借贷"]);
  const styles = async () =>
    (await listTags(db)).map(({ name, icon, color }) => [name, icon, color]);
  const find = async (name: string) => (await listTags(db)).find((tag) => tag.name === name)!;
  const save = (id: number, name: string, icon: string | null, color: string | null) =>
    saveTag(db, { id, name, icon, color, description: "" });

  expect(await save(crypto, "加密货币", "bitcoin", "4")).toBeUndefined();
  expect(await styles()).toEqual([
    ["加密货币", "bitcoin", "4"],
    ["加密货币/DeFi", "bitcoin", "4"],
    ["加密货币/DeFi/借贷", "bitcoin", "4"],
    ["美股", "dot", "1"],
  ]);
  // 中间一级单独设置后，再下一级跟随它。图标和颜色分开算，圆点也可以单独选。
  const defi = await find("加密货币/DeFi");
  expect(await save(defi.id, "加密货币/DeFi", "dot", null)).toBeUndefined();
  expect((await styles()).slice(1, 3)).toEqual([
    ["加密货币/DeFi", "dot", "4"],
    ["加密货币/DeFi/借贷", "dot", "4"],
  ]);
  // 变成最上级后没有可以跟随的，分配一个颜色。
  expect(await save(defi.id, "DeFi", null, null)).toBeUndefined();
  expect(await find("DeFi")).toMatchObject({ icon: "dot", color: "2", own: { color: "2" } });
  expect(await find("DeFi/借贷")).toMatchObject({ color: "2", own: { color: null } });
});

test("改名后两个标签变成上下级时，账户只留下级", async () => {
  const { db, binance, longbridge, crypto, stocks } = await setup();
  await setAccountTags(db, binance.id, ["加密货币", "链上/DeFi", "长期"]);
  await setAccountTags(db, longbridge.id, ["美股", "加密货币"]);
  const chain = (await listTags(db)).find(({ name }) => name === "链上")!;
  const values = { color: "1", description: "", icon: null };
  expect(await saveTag(db, { ...values, id: chain.id, name: "加密货币/链上" })).toBeUndefined();
  const tagsOf = async (accountId: number) =>
    (await listTags(db))
      .filter((tag) => tag.accountIds.includes(accountId))
      .map(({ name }) => name);
  expect(await tagsOf(binance.id)).toEqual(["加密货币/链上/DeFi", "长期"]);
  // 没有下级的账户不受影响。
  expect(await tagsOf(longbridge.id)).toEqual(["加密货币", "美股"]);
  const scopes = new Map((await listTags(db)).map(({ id, scope }) => [id, scope]));
  expect(scopes.get(crypto)).toEqual([binance.id, longbridge.id]);
  expect(scopes.get(stocks)).toEqual([longbridge.id]);
});

test("上级改名时下级一起改，还有下级时不能删除", async () => {
  const { db, binance, crypto } = await setup();
  await setAccountTags(db, binance.id, ["加密货币/DeFi/借贷"]);
  const values = { color: "1", description: "", icon: null };
  const names = async () => (await listTags(db)).map(({ name }) => name);

  expect(await saveTag(db, { ...values, id: crypto, name: "加密货币/币圈" })).toContain("自己下面");
  expect(await deleteTag(db, crypto)).toContain("2 个标签");
  // 移到还没有的上级下面，上级自动新建。
  expect(await saveTag(db, { ...values, id: crypto, name: "投资/币圈" })).toBeUndefined();
  expect(await names()).toEqual([
    "美股",
    "投资",
    "投资/币圈",
    "投资/币圈/DeFi",
    "投资/币圈/DeFi/借贷",
  ]);
  const lending = (await listTags(db)).at(-1)!;
  expect(lending.accountIds).toEqual([binance.id]);
  const long = "长".repeat(45);
  expect(await saveTag(db, { ...values, id: crypto, name: long })).toContain("太长");
  // 不同上级下面可以有同样的名称。
  expect(await saveTag(db, { ...values, name: "美股/DeFi" })).toBeUndefined();
  expect(await deleteTag(db, lending.id)).toBeUndefined();
});
