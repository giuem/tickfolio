import { randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { startSession } from "../auth/session";
import { accounts, agentKeys, contributions } from "../db/schema";
import type { SyncRequest } from "../jobs/engine";
import { at, coin, createPortfolio, holding, stock, usd } from "../portfolio/testing";
import { manual } from "../providers/manual";
import { replay } from "../providers/testing";
import { createKey, deleteKey, listKeys } from "./keys";
import { handleMcp } from "./server";
import type { ToolDeps } from "./tool";

const URL_ = "http://localhost/api/mcp";
type Args = Record<string, unknown>;

/** 今天是 2026-12-10，1 美元 = 7 元。asked 是要求后台做的事。 */
async function setup() {
  const portfolio = await createPortfolio("2026-12-10");
  const { db } = portfolio;
  const asked: string[] = [];
  const syncs = new Map<number, SyncRequest>();
  const deps: ToolDeps = {
    db,
    key: randomBytes(32),
    fetch: replay({}).fetch,
    findProvider: (id) => (id === manual.id ? manual : portfolio.deps.findProvider(id)),
    jobs: {
      syncingAccounts: async () => new Set<number>(),
      settleHistory: async (day) => void asked.push(`价格 ${day}`),
      coverRates: async (day) => void asked.push(`汇率 ${day}`),
      refreshNewInstruments: async () => void asked.push("重算"),
      requestSync: async (id) => syncs.get(id) ?? { state: "syncing" },
    },
  };
  const { id, token } = await createKey(db, "测试");
  /** 和真实的助手一样通过 HTTP 访问。 */
  const openClient = async (mode: "legacy" | "auto" = "auto") => {
    const client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode } });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(URL_), {
        fetch: (url, init) => handleMcp(deps, new Request(url, init)),
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    onTestFinished(() => client.close());
    return client;
  };
  let client: Client | undefined;
  const run = async (name: string, args: Args = {}) => {
    client ??= await openClient();
    const { content, isError } = await client.callTool({ name, arguments: args });
    const [block] = content;
    if (block?.type !== "text") throw new Error("应该返回文字");
    return { text: block.text, isError: isError ?? false };
  };
  return {
    ...portfolio,
    deps,
    asked,
    syncs,
    keyId: id,
    token,
    openClient,
    call: async (name: string, args?: Args) => {
      const { text, isError } = await run(name, args);
      if (isError) throw new Error(text);
      return JSON.parse(text);
    },
    refusal: async (name: string, args?: Args) => {
      const { text, isError } = await run(name, args);
      expect(isError, text).toBe(true);
      return text;
    },
  };
}

test("没有 key、key 不对、已经删除，或者只有登录的 Cookie，都不能访问", async () => {
  const { db, deps, keyId, token } = await setup();
  const visit = (headers: Record<string, string>) =>
    handleMcp(
      deps,
      new Request(URL_, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
  const cookie = (await startSession(db, new Request(URL_))).split(";")[0]!;
  const session = cookie.split("=")[1]!;
  const authorization = `Bearer ${token}`;
  expect((await visit({ authorization })).status).toBe(200);
  for (const headers of [
    {},
    { cookie },
    { authorization: `Bearer ${session}` },
    { authorization: `Bearer ${token}x` },
    { authorization: token },
  ] as Record<string, string>[]) {
    const response = await visit(headers);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
  }
  await deleteKey(db, keyId);
  expect((await visit({ authorization })).status).toBe(401);
});

test("数据库里不保存 key 原文，使用时间最多一分钟记一次", async () => {
  const { db, call, token } = await setup();
  expect(JSON.stringify(await db.select().from(agentKeys))).not.toContain(token);
  const lastUsed = async () => (await listKeys(db))[0]!.lastUsedAt;
  expect(await lastUsed()).toBeNull();
  await call("list_accounts");
  const first = new Date();
  expect(await lastUsed()).toEqual(first);
  vi.setSystemTime(first.getTime() + 59_000);
  await call("list_accounts");
  expect(await lastUsed()).toEqual(first);
  vi.setSystemTime(first.getTime() + 60_000);
  await call("list_accounts");
  expect(await lastUsed()).toEqual(new Date());
});

test.each([
  { mode: "legacy", version: "2025-11-25" },
  { mode: "auto", version: "2026-07-28" },
] as const)("$version 的客户端可以列出和调用工具", async ({ mode, version }) => {
  const { openClient } = await setup();
  const client = await openClient(mode);
  expect(client.getNegotiatedProtocolVersion()).toBe(version);
  const { tools } = await client.listTools();
  const effectOf = (name: string) => tools.find((tool) => tool.name === name)?.annotations;
  expect(effectOf("list_accounts")).toMatchObject({ readOnlyHint: true });
  expect(effectOf("create_manual_account")).toMatchObject({ destructiveHint: false });
  expect(effectOf("save_contribution")).toMatchObject({ destructiveHint: true });
  expect(effectOf("delete_contribution")).toMatchObject({ destructiveHint: true });
  const result = await client.callTool({
    name: "create_manual_account",
    arguments: { name: "甲" },
  });
  expect(result.content).toEqual([{ type: "text", text: '{"accountId":1}' }]);
});

test("新建手动账户并录入持仓后，可以查到，填 0 后就没有了", async () => {
  const { call, asked } = await setup();
  const { accountId } = await call("create_manual_account", { name: "银行" });
  const gold = { kind: "other", symbol: "金条", name: "金条", currency: "CNY" };
  const entry = { accountId, instrument: gold, mode: "quantity", price: "700" };
  await call("save_manual_holding", { ...entry, day: "2026-12-08", value: "1.123456789012" });
  expect(asked).toEqual(["价格 2026-12-08"]);
  const [held] = (await call("get_manual_account", { accountId })).holdings;
  // 修改时要照着填，所以数量不能舍入。
  expect(held).toMatchObject({ instrument: gold, quantity: "1.123456789012", value: "112.35" });
  expect((await call("list_holdings", { currency: "CNY" })).assets).toMatchObject([
    { accountId, name: "金条", quantity: "1.12345679", value: "786.42" },
  ]);
  // 不填日期就是今天。
  const { day } = await call("save_manual_holding", { ...entry, value: "0" });
  expect(day).toBe("2026-12-10");
  expect((await call("get_manual_account", { accountId })).holdings).toEqual([]);
});

test("不能录入页面上录不了的持仓", async () => {
  const { call, refusal, connect } = await setup();
  const { accountId } = await call("create_manual_account", { name: "银行" });
  const synced = await connect("币安");
  const enter = (args: Args) =>
    refusal("save_manual_holding", { accountId, mode: "quantity", value: "1", ...args });
  const apple = stock("AAPL", "苹果");
  const gold = { kind: "other", symbol: "金条", name: "金条", currency: "CNY" };
  expect(await enter({ instrument: { ...apple, market: undefined } })).toContain("没有这个资产");
  const index = { kind: "index", symbol: "SPX", name: "标普 500", currency: "USD" };
  expect(await enter({ instrument: index })).toContain("没有这个资产");
  expect(await enter({ instrument: apple, price: "100" })).toContain("只填数量");
  expect(await enter({ instrument: apple, mode: "amount" })).toContain("只填数量");
  expect(await enter({ instrument: gold })).toContain("price");
  expect(await enter({ instrument: apple, value: "很多" })).toContain("数字");
  expect(await enter({ instrument: apple, day: "2026-12-11" })).toContain("不能晚于今天");
  expect(await enter({ instrument: apple, accountId: 99 })).toContain("没有这个账户：99");
  expect(await enter({ instrument: apple, accountId: synced.id })).toContain("手动录入");
  expect((await call("get_manual_account", { accountId })).holdings).toEqual([]);
});

/** 币安从 12 月 5 日起有数据，8 日多了 50 美元。 */
async function withDeposit() {
  const context = await setup();
  const binance = await context.connect("币安");
  await binance.hold(at("2026-12-05"), [holding(usd, "1000")]);
  await binance.hold(at("2026-12-08"), [holding(usd, "1050")]);
  await binance.recompute();
  return { ...context, binance };
}

test("录入、修改和删除投入后，查到的结果跟着变", async () => {
  const { call, asked, refusal, binance } = await withDeposit();
  const manualFlows = async () =>
    (await call("list_cash_flows")).flows.filter((flow: Args) => flow.source === "manual");
  const entry = {
    date: "2026-01-05",
    direction: "in",
    amount: "7,000",
    currency: "CNY",
    target: { tagId: null, accountId: binance.id },
    coversPast: true,
    note: "工资",
  };
  const { id } = await call("save_contribution", entry);
  expect(asked).toEqual(["汇率 2026-01-05"]);
  expect(await manualFlows()).toMatchObject([
    { date: "2026-01-05", place: "币安", amount: "1000", note: "工资", contribution: { id } },
  ]);

  await call("save_contribution", { ...entry, id, direction: "out", currency: "USD" });
  const [changed] = await manualFlows();
  expect(changed).toMatchObject({
    amount: "-7000",
    contribution: { id, amount: "-7000", currency: "USD", accountId: binance.id, tagId: null },
  });

  const { deleted } = await call("delete_contribution", { id });
  expect(deleted).toMatchObject({ id, amount: "-7000", date: "2026-01-05", note: "工资" });
  expect(await manualFlows()).toEqual([]);
  expect(await refusal("delete_contribution", { id })).toContain(`没有这笔投入：${id}`);
  expect(await refusal("save_contribution", { ...entry, id })).toContain("已经删除");
});

test("开始自动识别之前的投入，总是按接入以前投的算", async () => {
  const { db, call, binance } = await withDeposit();
  expect(await call("list_accounts")).toMatchObject({
    accounts: [{ id: binance.id, cashFlowsSince: "2026-12-05" }],
  });
  const save = async (date: string, coversPast: boolean) => {
    const { id } = await call("save_contribution", {
      date,
      direction: "in",
      amount: "100",
      currency: "USD",
      target: { tagId: null, accountId: binance.id },
      coversPast,
      note: "",
    });
    const [saved] = await db.select().from(contributions).where(eq(contributions.id, id));
    return saved!.coversPast;
  };
  expect(await save("2026-12-04", false)).toBe(true);
  expect(await save("2026-12-05", false)).toBe(false);
  expect(await save("2026-12-05", true)).toBe(true);
});

test("投入算在不存在的标签或账户上时不保存", async () => {
  const { db, refusal } = await setup();
  const save = (target: Args) =>
    refusal("save_contribution", {
      date: "2026-12-01",
      direction: "in",
      amount: "100",
      currency: "USD",
      target,
      coversPast: true,
      note: "",
    });
  expect(await save({ tagId: null, accountId: 9 })).toContain("没有这个账户：9");
  expect(await save({ tagId: 9, accountId: null })).toContain("没有这个标签：9");
  expect(await db.$count(contributions)).toBe(0);
});

test("更正出入金的归类后，收益跟着变", async () => {
  const { call, refusal, binance } = await withDeposit();
  const gain = async () => (await call("get_overview", { range: "all" })).performance.gain;
  const { flows } = await call("list_cash_flows");
  const { target } = flows.find((flow: Args) => flow.date === "2026-12-08");
  expect(target).toEqual({ accountId: binance.id, date: "2026-12-08" });
  expect(await gain()).toBe("0");
  await call("correct_cash_flow", { target, category: "income" });
  expect(await gain()).toBe("50");
  const missing = { accountId: binance.id, date: "2026-12-07" };
  expect(await refusal("correct_cash_flow", { target: missing, category: "income" })).toBe(
    "没有找到这条记录。",
  );
  const initial = { accountId: binance.id, date: "2026-12-05" };
  expect(await refusal("correct_cash_flow", { target: initial, category: "income" })).toBe(
    "接入时的持仓不能算作收益。",
  );
});

test("标签可以新建、修改、加到账户上和删除", async () => {
  const { call, connect, refusal } = await setup();
  const { id: accountId } = await connect("币安");
  const tag = await call("save_tag", { name: "加密货币", icon: "bitcoin", description: "币" });
  // 没有给出的内容不变。
  expect(await call("save_tag", { id: tag.id, name: "币圈" })).toEqual({ ...tag, name: "币圈" });
  expect(await call("save_tag", { id: tag.id, name: "币圈", icon: null })).toMatchObject({
    icon: null,
    description: "币",
  });
  expect(await call("set_account_tags", { accountId, tags: ["币圈/交易所"] })).toEqual({
    tags: ["币圈/交易所"],
  });
  const { accounts, tags } = await call("list_accounts");
  expect(accounts).toMatchObject([{ id: accountId, tags: ["币圈/交易所"] }]);
  expect(tags).toMatchObject([
    { id: tag.id, name: "币圈", accountIds: [accountId] },
    { name: "币圈/交易所", accountIds: [accountId] },
  ]);

  expect(await refusal("delete_tag", { id: tag.id })).toContain("还有 1 个标签");
  const { deleted } = await call("delete_tag", { id: tags[1].id });
  expect(deleted).toMatchObject({ name: "币圈/交易所" });
  expect((await call("list_accounts")).accounts).toMatchObject([{ tags: [] }]);

  expect(await refusal("delete_tag", { id: 99 })).toContain("没有这个标签：99");
  expect(await refusal("save_tag", { id: 99, name: "长期" })).toContain("没有这个标签：99");
  expect(await refusal("set_account_tags", { accountId: 99, tags: ["长期"] })).toContain(
    "没有这个账户：99",
  );
  expect((await call("list_accounts")).tags).toMatchObject([{ name: "币圈" }]);
});

test("只看一部分账户，有不存在的 id 时报错，不会当成全部", async () => {
  const { call, connect, refusal } = await setup();
  const [first, second] = [await connect("甲"), await connect("乙")];
  await first.hold(at("2026-12-08"), [holding(usd, "100")]);
  await second.hold(at("2026-12-08"), [holding(usd, "30")]);
  await first.recompute();
  await second.recompute();
  await call("set_account_tags", { accountId: second.id, tags: ["长期"] });
  const { tags } = await call("list_accounts");
  const totalOf = async (args?: Args) => [
    (await call("get_overview", args)).total.value,
    (await call("list_holdings", args)).total.value,
    (await call("list_cash_flows", args)).count,
  ];
  expect(await totalOf()).toEqual(["130", "130", 2]);
  expect(await totalOf({ accountIds: [first.id] })).toEqual(["100", "100", 1]);
  expect(await totalOf({ tagIds: [tags[0].id] })).toEqual(["30", "30", 1]);

  const [{ instrumentId }] = (await call("list_holdings")).assets;
  for (const [name, args] of [
    ["get_overview", {}],
    ["list_holdings", {}],
    ["list_cash_flows", {}],
    ["get_income", {}],
    ["get_instrument", { instrumentId }],
  ] as const) {
    const problem = await refusal(name, { ...args, accountIds: [first.id, 98], tagIds: [99] });
    expect(problem).toBe("没有这个标签：99。没有这个账户：98。");
  }
  expect(await refusal("get_instrument", { instrumentId: 97 })).toContain("97");
});

test("不到 1 美元的资产默认不列出，只给出合计", async () => {
  const { call, connect, setPrices } = await setup();
  const account = await connect("币安");
  await account.hold(at("2026-12-08"), [holding(usd, "100"), holding(coin("DOGE"), "2")]);
  await setPrices(coin("DOGE"), { "2026-12-08": "0.25" });
  await account.recompute();
  const names = ({ assets }: { assets: Args[] }) => assets.map(({ name }) => name);
  const brief = await call("list_holdings");
  expect(names(brief)).toEqual(["美元现金"]);
  expect(brief.hiddenDust).toEqual({ count: 1, value: "0.5" });
  expect(names(await call("list_holdings", { includeDust: true }))).toEqual(["美元现金", "DOGE"]);
});

test("时间很长时，走势只给出几十个点，最后一天的一定有", async () => {
  const { call, connect } = await setup();
  const account = await connect("甲");
  await account.hold(at("2026-01-02"), [holding(usd, "100")]);
  await account.recompute();
  const { performance } = await call("get_overview", { range: "all" });
  const { assets } = await call("list_holdings");
  const { instrumentId } = assets[0];
  const { values } = await call("get_instrument", { instrumentId, range: "all" });
  for (const points of [performance.history, values]) {
    expect(points.length).toBeGreaterThan(30);
    expect(points.length).toBeLessThanOrEqual(61);
    expect(points.at(-1)).toMatchObject({ date: "2026-12-10", value: "100" });
  }
});

test("可以修改账户的设置，没有给出的不变", async () => {
  const { call, connect, refusal, asked } = await setup();
  const { id: accountId } = await connect("币安");
  expect(await call("update_account", { accountId, recordCashFlows: false })).toEqual({
    accountId,
    name: "币安",
    schedule: "default",
    recordCashFlows: false,
  });
  expect(asked).toEqual(["重算"]);
  await call("update_account", { accountId, name: "币安主账户", schedule: "daily" });
  expect((await call("list_accounts")).accounts).toMatchObject([
    { name: "币安主账户", schedule: "daily", recordCashFlows: false },
  ]);
  expect(await refusal("update_account", { accountId })).toContain("至少给出一项");
  expect(await refusal("update_account", { accountId: 99, name: "丙" })).toContain(
    "没有这个账户：99",
  );
  const bank = await call("create_manual_account", { name: "银行" });
  expect(await refusal("update_account", { ...bank, schedule: "daily" })).toContain("只能改名称");
  expect(await call("update_account", { ...bank, name: "存款" })).toMatchObject({ name: "存款" });
});

test("更新账户时，说明哪些没有开始更新", async () => {
  const { call, connect, refusal, syncs } = await setup();
  const [first, second] = [await connect("甲"), await connect("乙")];
  syncs.set(second.id, { state: "too_soon", retryAt: new Date(Date.now() + 30_000) });
  const skipped = { id: second.id, name: "乙", problem: "刚刚更新过，请过 30 秒再试。" };
  expect(await call("sync_accounts")).toEqual({
    accounts: [{ id: first.id, name: "甲" }, skipped],
  });
  expect(await call("sync_accounts", { accountId: second.id })).toEqual({ accounts: [skipped] });
  expect(await refusal("sync_accounts", { accountId: 99 })).toContain("没有这个账户：99");
});

test("不给出凭证", async () => {
  const { db, call, connect } = await setup();
  const { id } = await connect("币安");
  await db.update(accounts).set({ credentials: "密文" }).where(eq(accounts.id, id));
  expect(JSON.stringify(await call("list_accounts"))).not.toContain("密文");
});

test("意外错误只记日志，不把 SQL 给助手看", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { db, refusal } = await setup();
  await db.execute(sql`drop table contributions`);
  const problem = await refusal("list_cash_flows");
  expect(problem).toBe("出现意外错误，可能只完成了一部分。重试之前先查一下现在的数据。");
  expect(String(log.mock.calls[0]![1])).toContain("contributions");
});
