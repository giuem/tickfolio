import { describe, expect, test } from "vite-plus/test";
import { z } from "zod";
import { Decimal } from "../decimal";
import { CredentialsError, RateLimitedError, TemporaryError, toProviderError } from "./errors";
import type { Context, PositionProvider, ProviderPosition } from "./types";

type Reply = { status?: number; headers?: Record<string, string>; body: unknown };
/** 键是“方法 主机/路径”，请求参数不同而响应不同时，在后面加上“?参数=值”。 */
export type Replies = Record<string, unknown>;

const isReply = (value: unknown): value is Reply =>
  typeof value === "object" && value !== null && "body" in value;

/** 项目名不能发给外部服务，请求头、地址和请求体里都不能有。 */
function assertNoProjectName({ href }: URL, { headers, body }: RequestInit) {
  const isText = typeof body === "string" || body instanceof URLSearchParams;
  const sent = [href, ...new Headers(headers).values(), isText ? body.toString() : ""].join("\n");
  if (/tickfolio/i.test(sent)) throw new Error("不能把项目名发给外部服务");
}

/** 用准备好的响应代替网络。没有准备的请求会失败，所以测试不会意外联网。 */
export function replay(replies: Replies, intercept?: (request: string) => Response | undefined) {
  const requests: { name: string; url: URL; init: RequestInit }[] = [];
  const fetchMock = async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const base = `${init.method ?? "GET"} ${url.host}${url.pathname}`;
    const params = [...url.searchParams].map(([key, value]) => `${base}?${key}=${value}`);
    const name = params.find((key) => key in replies) ?? base;
    requests.push({ name, url, init });
    assertNoProjectName(url, init);
    const intercepted = intercept?.(name);
    if (intercepted) return intercepted;
    if (!(name in replies)) throw new Error(`没有准备这个响应：${name}`);
    const value = replies[name];
    const { status = 200, headers, body } = isReply(value) ? value : { body: value };
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return new Response(text, { status, headers });
  };
  return { fetch: fetchMock as typeof fetch, requests };
}

export function createContext<C>(credentials: C, fetchMock: typeof fetch): Context<C> {
  return {
    credentials,
    fetch: fetchMock,
    signal: new AbortController().signal,
    now: new Date("2026-12-24T04:00:00Z"),
  };
}

/** 把持仓整理成便于比较的形式，顺序不影响结果。 */
export function summarize(positions: ProviderPosition[]) {
  const totals = new Map<string, Decimal>();
  for (const position of positions) {
    const { kind, symbol } = position.instrument;
    const key = `${kind}:${symbol}`;
    const value = "quantity" in position ? position.quantity : position.amount;
    totals.set(key, (totals.get(key) ?? new Decimal(0)).plus(value));
  }
  return Object.fromEntries([...totals].map(([key, value]) => [key, value.toString()]));
}

/**
 * 每个 provider 都要通过的检查。
 * 逐个让请求失败这一项最重要：吞掉任何一个子账户的错误，都会让资产凭空减少。
 */
export function describeProvider<C>(
  provider: PositionProvider<C>,
  options: {
    credentials: C;
    replies: Replies;
    /** 键是“类型:代码”，值是各子账户合计。 */
    expected: Record<string, string>;
    /** 平台上的账户编号。平台不提供的填空数组。 */
    accountIds: string[];
    /** 平台表示凭证失效和限流的响应，对所有请求生效。 */
    credentialsRejected: Reply;
    rateLimited: Reply;
    /** 失败也不影响持仓完整性的请求，例如查询 key 权限。 */
    optionalRequests?: string[];
  },
) {
  const { credentials, replies, expected } = options;
  const run = async (intercept?: (request: string) => Response | undefined) => {
    const { fetch, requests } = replay(replies, intercept);
    const snapshot = await provider.fetchPositions(createContext(credentials, fetch));
    return { snapshot, requests };
  };
  const respond = ({ status = 200, headers, body }: Reply) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  const failure = async (intercept: (request: string) => Response | undefined) => {
    const error = await run(intercept).then(
      () => undefined,
      (cause: unknown) => toProviderError(cause),
    );
    const secrets = Object.values(credentials ?? {}).filter((value) => typeof value === "string");
    for (const secret of secrets) expect(error?.message ?? "").not.toContain(secret);
    return error;
  };

  describe(`${provider.name}：共用检查`, () => {
    test("返回全部子账户的持仓", async () => {
      const { snapshot } = await run();
      expect(summarize(snapshot.positions)).toEqual(expected);
      expect(snapshot.accountIds ?? []).toEqual(options.accountIds);
    });

    test("任何一个请求失败，整次更新都失败", async () => {
      const { requests } = await run();
      const required = new Set(requests.map((request) => request.name));
      for (const name of options.optionalRequests ?? []) required.delete(name);
      expect(required.size).toBeGreaterThan(0);
      for (const target of required) {
        const broken = [
          () => new Response("", { status: 503 }),
          () => new Response("<html>", { status: 200 }),
          () => new Response("{}", { status: 200 }),
        ];
        for (const reply of broken) {
          const error = await failure((name) => (name === target ? reply() : undefined));
          expect(error, `${target} 失败后没有报错`).toBeDefined();
        }
      }
    });

    test("凭证失效、限流和临时故障分得清", async () => {
      expect(await failure(() => respond(options.credentialsRejected))).toBeInstanceOf(
        CredentialsError,
      );
      const limited = await failure(() => respond(options.rateLimited));
      expect(limited).toBeInstanceOf(RateLimitedError);
      expect((limited as RateLimitedError).retryAt.getTime()).toBeGreaterThan(Date.now());
      expect(await failure(() => new Response("", { status: 502 }))).toBeInstanceOf(TemporaryError);
    });
  });
}

/** 只用于测试的平台。余额和故障由测试控制。 */
export function createMemoryProvider() {
  const state = {
    apiKey: "good-key",
    accountIds: [] as string[],
    balances: { BTC: "1.5" } as Record<string, string>,
    failWith: undefined as Error | undefined,
    flows: [] as { id: string; at: Date; amount: string }[],
    /** 为空表示平台现在给不全。 */
    incomes: [] as { id: string; at: Date; amount: string }[] | undefined,
    /** 每次从什么时候取起。 */
    incomesAsked: [] as Date[],
    calls: 0,
    beforeReply: async () => {},
  };
  const crypto = (symbol: string) => ({
    kind: "crypto" as const,
    symbol,
    name: symbol,
    currency: "USD",
  });
  const provider: PositionProvider<{ apiKey: string }> = {
    id: "memory",
    name: "内存平台",
    auth: {
      type: "fields",
      schema: z.object({ apiKey: z.string().min(1) }),
      fields: [{ name: "apiKey", label: "API key" }],
    },
    schedule: { every: 60, minInterval: 1 },
    async fetchPositions({ credentials }) {
      state.calls += 1;
      await state.beforeReply();
      if (state.failWith) throw state.failWith;
      if (credentials.apiKey !== state.apiKey) throw new CredentialsError("API key 已失效。");
      return {
        accountIds: state.accountIds,
        positions: Object.entries(state.balances).map(([symbol, quantity]) => ({
          instrument: crypto(symbol),
          quantity: new Decimal(quantity),
        })),
      };
    },
    async fetchCashFlows(_ctx, { from, to }) {
      return state.flows
        .filter((flow) => flow.at >= from && flow.at <= to)
        .map((flow) => ({
          externalId: flow.id,
          occurredAt: flow.at,
          instrument: crypto("BTC"),
          amount: new Decimal(flow.amount),
        }));
    },
    async fetchIncomes(_ctx, { from, to }) {
      state.incomesAsked.push(from);
      return state.incomes
        ?.filter(({ at }) => at > from && at <= to)
        .map(({ id, at, amount }) => ({
          externalId: id,
          occurredAt: at,
          kind: "interest" as const,
          amount: new Decimal(amount),
          currency: "USD",
        }));
    },
  };
  return { provider: provider as PositionProvider, state };
}
