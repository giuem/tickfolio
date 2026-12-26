import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { eq } from "drizzle-orm";
import { expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import type { Database } from "../db/client";
import { accounts, cashFlows, incomes, instruments, positions, snapshots } from "../db/schema";
import { createTestDb } from "../db/testing";
import { Decimal } from "../decimal";
import { CredentialsError, RateLimitedError } from "../providers/errors";
import { createMemoryProvider, replay } from "../providers/testing";
import type { PositionProvider } from "../providers/types";
import { decryptCredentials, encryptCredentials } from "./credentials";
import { connectAccount, reconnectAccount, syncAccount, type SyncDeps } from "./sync";

async function createDeps(provider: PositionProvider): Promise<SyncDeps> {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const db = await createTestDb();
  return { db, key: randomBytes(32), fetch: replay({}).fetch, findProvider: () => provider };
}

/** 账户最新一份快照里的持仓。 */
async function latestHoldings(db: Database, accountId: number) {
  const [latest] = (
    await db.select().from(snapshots).where(eq(snapshots.accountId, accountId))
  ).toSorted((a, b) => b.id - a.id);
  const rows = await db
    .select({ symbol: instruments.symbol, quantity: positions.quantity })
    .from(positions)
    .innerJoin(instruments, eq(instruments.id, positions.instrumentId))
    .where(eq(positions.snapshotId, latest!.id));
  return Object.fromEntries(rows.map((row) => [row.symbol, row.quantity]));
}

async function readAccount(db: Database, accountId: number) {
  const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  return account!;
}

test("连接、同步、失效、重新连接", async () => {
  const { provider, state } = createMemoryProvider();
  const deps = await createDeps(provider);
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  expect(await latestHoldings(deps.db, id)).toEqual({ BTC: "1.5" });

  state.balances = { BTC: "2", ETH: "10" };
  expect(await syncAccount(deps, id)).toBeUndefined();
  expect(await latestHoldings(deps.db, id)).toEqual({ BTC: "2", ETH: "10" });

  state.apiKey = "rotated-key";
  expect(await syncAccount(deps, id)).toBeInstanceOf(CredentialsError);
  expect(await readAccount(deps.db, id)).toMatchObject({
    status: "reauth_required",
    lastError: "API key 已失效。",
  });
  expect(await latestHoldings(deps.db, id)).toEqual({ BTC: "2", ETH: "10" });

  await expect(reconnectAccount(deps, id, { apiKey: "still-wrong" })).rejects.toBeInstanceOf(
    CredentialsError,
  );
  expect((await readAccount(deps.db, id)).status).toBe("reauth_required");

  await reconnectAccount(deps, id, { apiKey: "rotated-key" });
  expect(await readAccount(deps.db, id)).toMatchObject({ status: "active", lastError: null });
  expect(await deps.db.select().from(snapshots)).toHaveLength(3);
});

test("测试连接失败时不保存账户", async () => {
  const { provider } = createMemoryProvider();
  const deps = await createDeps(provider);
  await expect(
    connectAccount(deps, provider, { name: "主账户" }, { apiKey: "wrong" }),
  ).rejects.toBeInstanceOf(CredentialsError);
  await expect(
    connectAccount(deps, provider, { name: "主账户" }, { apiKey: "" }),
  ).rejects.toBeInstanceOf(z.ZodError);
  expect(await deps.db.select().from(accounts)).toEqual([]);
});

test("用另一个 key 添加同一个账户时不保存，并说明是哪个", async () => {
  const { provider, state } = createMemoryProvider();
  const deps = await createDeps(provider);
  const connect = (name: string) =>
    connectAccount(deps, provider, { name }, { apiKey: "good-key" });
  // 取不到编号的平台不检查。
  const first = await connect("主账户");
  const other = await connect("子账户");
  // 以前添加的账户，更新后补上编号。
  state.accountIds = ["1001", "1002"];
  await syncAccount(deps, first);
  expect((await readAccount(deps.db, first)).platformIds).toEqual(["1001", "1002"]);

  state.accountIds = ["1002"];
  await expect(connect("又一个")).rejects.toThrow("已经添加过了，是账户“主账户”。");
  await expect(reconnectAccount(deps, other, { apiKey: "good-key" })).rejects.toThrow("主账户");
  expect(await deps.db.select().from(accounts)).toHaveLength(2);

  // 重新连接自己不算重复。这次没有取到编号时，保留原来的。
  state.accountIds = [];
  await reconnectAccount(deps, first, { apiKey: "good-key" });
  expect((await readAccount(deps.db, first)).platformIds).toEqual(["1001", "1002"]);

  // 不同平台的编号可能碰巧相同。
  state.accountIds = ["1001"];
  await connectAccount(
    deps,
    { ...provider, id: "another" },
    { name: "别的平台" },
    { apiKey: "good-key" },
  );
});

test("更新失败时保留上一次的快照，并记录错误和时间", async () => {
  const { provider, state } = createMemoryProvider();
  const deps = await createDeps(provider);
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  const before = await readAccount(deps.db, id);

  state.failWith = new RateLimitedError("请求过于频繁。", new Date(Date.now() + 60_000));
  expect(await syncAccount(deps, id)).toBeInstanceOf(RateLimitedError);
  state.failWith = new Error("apiKey=good-key 泄露在原始错误里");
  expect((await syncAccount(deps, id))?.message).not.toContain("good-key");

  const after = await readAccount(deps.db, id);
  expect(after).toMatchObject({ status: "active", lastSuccessAt: before.lastSuccessAt });
  expect(after.lastError).not.toContain("good-key");
  expect(after.lastErrorAt).toBeInstanceOf(Date);
  expect(await deps.db.select().from(snapshots)).toHaveLength(1);
  expect(await latestHoldings(deps.db, id)).toEqual({ BTC: "1.5" });
});

test("重复同步不产生重复的出入金，连接之前的不记录", async () => {
  const { provider, state } = createMemoryProvider();
  const deps = await createDeps(provider);
  state.flows = [{ id: "old", at: new Date(Date.now() - 3_600_000), amount: "9" }];
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  state.flows.push({ id: "new", at: new Date(), amount: "0.5" });
  await syncAccount(deps, id);
  await syncAccount(deps, id);
  expect(await deps.db.select().from(cashFlows)).toMatchObject([
    { externalId: "new", amount: "0.5", source: "platform" },
  ]);
});

test("分红和利息从第一份快照取起，之后只取最近的，补了更早的历史就重新取全部", async () => {
  const { provider, state } = createMemoryProvider();
  const deps = await createDeps(provider);
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3_600_000);
  const saved = async () =>
    (await deps.db.select().from(incomes)).map(({ externalId }) => externalId).toSorted();
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  const connected = (await readAccount(deps.db, id)).createdAt;
  state.incomes = [{ id: "old", at: daysAgo(100), amount: "1" }];
  await syncAccount(deps, id);
  expect(state.incomesAsked).toEqual([connected]);
  expect(await saved()).toEqual([]);

  const history = daysAgo(200);
  await deps.db.insert(snapshots).values({ accountId: id, takenAt: history, source: "backfill" });
  await syncAccount(deps, id);
  expect(state.incomesAsked.at(-1)).toEqual(history);
  expect(await saved()).toEqual(["old"]);

  state.incomes.push({ id: "new", at: new Date(), amount: "2" });
  await syncAccount(deps, id);
  await syncAccount(deps, id);
  expect(state.incomesAsked.at(-1)!.getTime()).toBeGreaterThan(daysAgo(8).getTime());
  expect(await saved()).toEqual(["new", "old"]);

  // 平台给不全的那段时间过后，要从头再取，否则中间会缺。
  state.incomes = undefined;
  await syncAccount(deps, id);
  state.incomes = [{ id: "between", at: daysAgo(50), amount: "3" }];
  await syncAccount(deps, id);
  expect(state.incomesAsked.at(-1)).toEqual(history);
  expect(await saved()).toEqual(["between", "new", "old"]);
});

test("同一资产在多个子账户时合并，数量为零的不保存", async () => {
  const { provider } = createMemoryProvider();
  const eth = { kind: "crypto" as const, symbol: "ETH", name: "ETH", currency: "USD" };
  const sol = { ...eth, symbol: "SOL", name: "SOL" };
  provider.fetchPositions = async () => ({
    positions: [
      { instrument: eth, quantity: new Decimal("1.1") },
      { instrument: eth, quantity: new Decimal("2.2") },
      { instrument: sol, quantity: new Decimal("0") },
    ],
  });
  const deps = await createDeps(provider);
  const id = await connectAccount(deps, provider, { name: "主账户" }, { apiKey: "good-key" });
  expect(await latestHoldings(deps.db, id)).toEqual({ ETH: "3.3" });
});

test("几个账户同时第一次同步相同的资产", async () => {
  const { provider, state } = createMemoryProvider();
  state.balances = { BTC: "1", ETH: "1", SOL: "1" };
  const deps = await createDeps(provider);
  await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      connectAccount(deps, provider, { name: `账户 ${i}` }, { apiKey: "good-key" }),
    ),
  );
  expect(await deps.db.select().from(instruments)).toHaveLength(3);
});

test("令牌刷新后立即保存，并发时只刷新一次", async () => {
  const memory = createMemoryProvider().provider;
  const token = z.object({ access: z.string(), refresh: z.string() });
  let refreshes = 0;
  const provider = {
    ...memory,
    auth: {
      type: "oauth",
      schema: token,
      authorize: async () => ({ url: "", pending: {} }),
      exchange: async () => ({ access: "", refresh: "" }),
      needsRefresh: (credentials) => credentials.access === "expired",
      refresh: async (credentials) => {
        refreshes += 1;
        // 留出时间让另一个任务也走到刷新这一步。
        await sleep(100);
        // refresh token 只能用一次。
        if (credentials.refresh !== "r1") throw new CredentialsError("授权已失效。");
        return { access: "fresh", refresh: "r2" };
      },
    },
    fetchPositions: async ({ credentials }) => {
      expect(credentials.access).toBe("fresh");
      throw new Error("刷新之后的步骤失败");
    },
  } satisfies PositionProvider<z.infer<typeof token>> as unknown as PositionProvider;
  const deps = await createDeps(provider);
  const [account] = await deps.db
    .insert(accounts)
    .values({
      providerId: "oauth",
      name: "主账户",
      credentials: encryptCredentials({ access: "expired", refresh: "r1" }, deps.key),
    })
    .returning();
  await Promise.all([syncAccount(deps, account!.id), syncAccount(deps, account!.id)]);
  expect(refreshes).toBe(1);
  const saved = await readAccount(deps.db, account!.id);
  expect(decryptCredentials(saved.credentials!, deps.key)).toEqual({
    access: "fresh",
    refresh: "r2",
  });
  expect(saved.status).toBe("active");
});

test("凭证加密后不含原文，密钥不对或内容被改时无法解密", () => {
  const key = randomBytes(32);
  const encrypted = encryptCredentials({ apiKey: "good-key" }, key);
  expect(Buffer.from(encrypted.split(".")[2]!, "base64url").toString()).not.toContain("good-key");
  expect(encryptCredentials({ apiKey: "good-key" }, key)).not.toBe(encrypted);
  expect(decryptCredentials(encrypted, key)).toEqual({ apiKey: "good-key" });
  expect(() => decryptCredentials(encrypted, randomBytes(32))).toThrow();
  const [iv, tag, data] = encrypted.split(".") as [string, string, string];
  const tampered = Buffer.from(data, "base64url");
  tampered[0]! ^= 1;
  expect(() =>
    decryptCredentials([iv, tag, tampered.toString("base64url")].join("."), key),
  ).toThrow();
});
