import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, test, vi } from "vite-plus/test";
import { accounts, oauthRequests, snapshots } from "../db/schema";
import { createTestDb } from "../db/testing";
import { longbridge } from "../providers/longbridge";
import { replay, type Replies } from "../providers/testing";
import type { PositionProvider } from "../providers/types";
import { decryptCredentials, encryptCredentials } from "./credentials";
import { finishOAuth, startOAuth } from "./oauth";
import { syncAccount, type SyncDeps } from "./sync";

const API = "openapi.longbridge.com";
const TOKEN = `POST ${API}/oauth2/token`;
const ACCOUNT = `GET ${API}/v1/asset/account`;
const origin = "https://portfolio.example.com";
const ok = (data: unknown) => ({ code: 0, message: "success", data });

async function setup() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const replies: Replies = {
    [`POST ${API}/oauth2/register`]: { status: 201, body: { client_id: "client-1" } },
    [TOKEN]: { access_token: "access-1", refresh_token: "refresh-1", expires_in: 2592000 },
    [ACCOUNT]: ok({
      list: [
        {
          net_assets: "100.5",
          currency: "USD",
          cash_infos: [{ currency: "USD", available_cash: "100.5", frozen_cash: "0" }],
        },
      ],
    }),
    [`GET ${API}/v1/asset/stock`]: ok({ list: [] }),
    [`GET ${API}/v1/asset/fund`]: ok({ list: [] }),
    [`GET ${API}/v1/asset/cashflow`]: ok({ list: [] }),
  };
  const { fetch, requests } = replay(replies);
  const provider = longbridge as PositionProvider<any>;
  const deps: SyncDeps = {
    db: await createTestDb(),
    key: randomBytes(32),
    fetch,
    findProvider: () => provider,
  };
  const start = async (accountId?: number) => {
    const url =
      accountId === undefined
        ? await startOAuth(deps, {
            provider: "longbridge",
            origin,
            name: "长桥",
            schedule: "daily",
            recordCashFlows: false,
          })
        : await startOAuth(deps, { origin, accountId });
    return new URL(url).searchParams.get("state")!;
  };
  const finish = (params: Record<string, string>) => finishOAuth(deps, new URLSearchParams(params));
  const connect = async () => {
    const result = await finish({ code: "code-1", state: await start() });
    if (!("connected" in result)) throw new Error(`连接失败：${result.error}`);
    return result.connected;
  };
  const read = async (id: number) =>
    (await deps.db.select().from(accounts).where(eq(accounts.id, id)))[0]!;
  return { deps, replies, requests, start, finish, connect, read };
}

test("授权完成后新建账户，保存第一份快照和加密的令牌", async () => {
  const { deps, connect, read, requests } = await setup();
  const id = await connect();
  const account = await read(id);
  expect(account).toMatchObject({
    providerId: "longbridge",
    name: "长桥",
    schedule: "daily",
    recordCashFlows: false,
    status: "active",
  });
  expect(decryptCredentials(account.credentials!, deps.key)).toMatchObject({
    accessToken: "access-1",
    refreshToken: "refresh-1",
  });
  expect(await deps.db.select().from(snapshots)).toHaveLength(1);
  const redirectUris = requests
    .filter(({ name }) => name.includes("/oauth2/"))
    .map(({ init }) =>
      typeof init.body === "string"
        ? JSON.parse(init.body).redirect_uris[0]
        : (init.body as URLSearchParams).get("redirect_uri"),
    );
  expect(redirectUris).toEqual([`${origin}/oauth/callback`, `${origin}/oauth/callback`]);
});

test("state 和 PKCE verifier 不以明文保存", async () => {
  const { deps, start } = await setup();
  const state = await start();
  const [request] = await deps.db.select().from(oauthRequests);
  expect(JSON.stringify(request)).not.toContain(state);
  const { verifier } = decryptCredentials(request!.pending, deps.key) as { verifier: string };
  expect(JSON.stringify(request)).not.toContain(verifier);
});

test("state 只能用一次，伪造和过期的不接受", async () => {
  const { deps, start, finish, requests } = await setup();
  const state = await start();
  const results = await Promise.all([
    finish({ code: "code-1", state }),
    finish({ code: "code-1", state }),
  ]);
  expect(results.filter((result) => "connected" in result)).toHaveLength(1);
  expect(results).toContainEqual({ error: "expired" });

  const before = requests.length;
  expect(await finish({ code: "code-1", state: "forged" })).toEqual({ error: "expired" });
  expect(await finish({ code: "code-1" })).toEqual({ error: "expired" });
  const late = await start();
  await deps.db.update(oauthRequests).set({ expiresAt: new Date(Date.now() - 1000) });
  expect(await finish({ code: "code-1", state: late })).toEqual({ error: "expired" });
  // 除了重新发起时的注册，没有请求过平台。
  expect(requests).toHaveLength(before + 1);
  expect(await deps.db.select().from(accounts)).toHaveLength(1);
});

test("拒绝授权和换取失败时不保存账户，state 也作废", async () => {
  const { deps, replies, start, finish } = await setup();
  const denied = await start();
  expect(await finish({ error: "access_denied", state: denied })).toEqual({ error: "denied" });
  expect(await finish({ code: "code-1", state: denied })).toEqual({ error: "expired" });
  expect(await finish({ error: "server_error", state: await start() })).toEqual({
    error: "temporary",
  });

  replies[TOKEN] = { status: 400, body: { error: "invalid_grant" } };
  expect(await finish({ code: "bad", state: await start() })).toEqual({ error: "credentials" });
  replies[TOKEN] = { status: 503, body: "" };
  expect(await finish({ code: "code-1", state: await start() })).toEqual({ error: "temporary" });
  expect(await deps.db.select().from(accounts)).toEqual([]);
  expect(await deps.db.select().from(oauthRequests)).toEqual([]);
});

test("授权的是已经添加过的账户时不保存，重新授权自己不算重复", async () => {
  const { deps, replies, start, finish, connect } = await setup();
  const payload = Buffer.from(JSON.stringify({ mid: 3162 })).toString("base64url");
  const token = { access_token: `e30.${payload}.sign`, refresh_token: "r", expires_in: 2592000 };
  replies[TOKEN] = token;
  const id = await connect();
  expect(await finish({ code: "code-2", state: await start() })).toEqual({ error: "duplicate" });
  expect(await deps.db.select().from(accounts)).toHaveLength(1);
  expect(await finish({ code: "code-3", state: await start(id) })).toEqual({ connected: id });
});

test("刷新失败时区分授权失效和网络故障，重新授权后保留历史", async () => {
  const { deps, replies, start, finish, connect, read } = await setup();
  const id = await connect();
  const issued = decryptCredentials((await read(id)).credentials!, deps.key) as object;
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  await deps.db
    .update(accounts)
    .set({ credentials: encryptCredentials({ ...issued, expiresAt }, deps.key) });

  replies[TOKEN] = { status: 503, body: "" };
  await syncAccount(deps, id);
  expect((await read(id)).status).toBe("active");

  replies[TOKEN] = { status: 400, body: { error: "invalid_grant" } };
  await syncAccount(deps, id);
  expect(await read(id)).toMatchObject({
    status: "reauth_required",
    lastError: "长桥的授权已失效，请重新连接。",
  });

  replies[TOKEN] = { access_token: "access-2", refresh_token: "refresh-2", expires_in: 2592000 };
  expect(await finish({ code: "code-2", state: await start(id) })).toEqual({ connected: id });
  const account = await read(id);
  expect(account).toMatchObject({
    status: "active",
    lastError: null,
    name: "长桥",
    schedule: "daily",
  });
  expect(decryptCredentials(account.credentials!, deps.key)).toMatchObject({
    accessToken: "access-2",
  });
  expect(await deps.db.select().from(accounts)).toHaveLength(1);
  expect(await deps.db.select().from(snapshots)).toHaveLength(2);
});
