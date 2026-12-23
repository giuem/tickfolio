import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { CredentialsError, RateLimitedError, TemporaryError } from "../errors";
import { createContext } from "../testing";
import { createClient, type Exchange, ExchangeError, readPages, type Rejection } from "./client";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {}) }));
beforeEach(() => void vi.mocked(sleep).mockClear());

const url = new URL("https://api.example/balance");
const REJECTIONS: Record<string, Rejection> = {
  "1": "key",
  "2": "permission",
  "3": "ip",
  "4": "region",
  "5": "clock",
  "6": "rate",
  "7": "access",
};

/** 平台时间比本机快一小时，时间戳相差超过 30 秒就拒绝。 */
function createExchange(reply: () => Response = () => Response.json({ code: "0" })) {
  const serverNow = () => Date.now() + 3_600_000;
  const calls = { requests: 0, serverTime: 0 };
  const methods: (string | undefined)[] = [];
  const exchange: Exchange<string> = {
    name: "示例",
    interval: 200,
    sign: (_url, now) => ({ timestamp: String(now.getTime()) }),
    serverTime: async () => {
      calls.serverTime += 1;
      return serverNow();
    },
    readError: (body) => {
      const { code, message = "" } = body as { code: string; message?: string };
      return code === "0" ? undefined : { code, message };
    },
    rejections: REJECTIONS,
  };
  const strict = async (_input: unknown, init?: RequestInit) => {
    calls.requests += 1;
    methods.push(init?.method);
    const sent = Number(new Headers(init?.headers).get("timestamp"));
    if (Math.abs(sent - serverNow()) > 30_000) return Response.json({ code: "5" });
    return reply();
  };
  return {
    calls,
    methods,
    get: createClient(exchange, createContext("secret", strict as typeof fetch)),
  };
}

test("可以用 POST 发送，校准时间后重发也不变", async () => {
  const { get, methods } = createExchange();
  await get(url, 0, "POST");
  await get(url);
  expect(methods).toEqual(["POST", "POST", "GET"]);
});

const failure = (reply: () => Response) =>
  createExchange(reply)
    .get(url)
    .then(
      () => undefined,
      (error: unknown) => error as Error,
    );

test("时间戳被拒绝时校准一次并重发，同时发出的请求共用结果", async () => {
  const { get, calls } = createExchange();
  const paths = ["a", "b", "c"].map((path) => new URL(path, url));
  await Promise.all(paths.map((path) => get(path)));
  expect(calls).toEqual({ requests: 6, serverTime: 1 });
  await get(url);
  expect(calls).toEqual({ requests: 7, serverTime: 1 });
});

test("校准后仍被拒绝时，提示校准服务器时间", async () => {
  const error = await failure(() => Response.json({ code: "5" }));
  expect(error).toBeInstanceOf(TemporaryError);
  expect(error?.message).toContain("请校准时间");
});

test("各类拒绝转成对应的错误", async () => {
  const cases = [
    { code: "1", type: CredentialsError, text: "不接受这组 API key" },
    { code: "2", type: CredentialsError, text: "没有读取权限" },
    { code: "3", type: TemporaryError, text: "白名单" },
    { code: "4", type: TemporaryError, text: "地区" },
    { code: "6", type: RateLimitedError, text: "过于频繁" },
    { code: "7", type: CredentialsError, text: "没有这个账户的读取权限（/balance）" },
  ];
  for (const { code, type, text } of cases) {
    const error = await failure(() => Response.json({ code }, { status: 401 }));
    expect(error).toBeInstanceOf(type);
    expect(error?.message).toContain(text);
  }
});

test("IP 不在白名单时写出平台看到的地址", async () => {
  for (const ip of ["203.0.113.7", "2001:db8::7"]) {
    const message = `Your IP ${ip} is not included in your API key's IP whitelist.`;
    const error = await failure(() => Response.json({ code: "3", message }));
    expect(error?.message).toContain(ip);
  }
});

test("防火墙返回网页，或状态码是 451 时，说明是地区限制", async () => {
  const replies = [
    () => new Response("<html>", { status: 403 }),
    () => Response.json({ code: "0" }, { status: 451 }),
  ];
  for (const reply of replies) expect((await failure(reply))?.message).toContain("地区");
});

test("没有归类的错误保留错误码，原文只进日志", async () => {
  const error = await failure(() => Response.json({ code: "99", message: "raw detail" }));
  expect(error).toBeInstanceOf(ExchangeError);
  expect(error).toMatchObject({ code: "99", cause: "raw detail" });
  expect(error?.message).toContain("99（/balance）");
  expect(error?.message).not.toContain("raw detail");
});

test("同一接口按间隔发送，不同接口互不等待", async () => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] });
  try {
    const { get } = createExchange();
    await get(url);
    vi.mocked(sleep).mockClear();
    vi.setSystemTime(10_000);
    await Promise.all([get(url), get(url, 1_000), get(url), get(new URL("/other", url))]);
    expect(vi.mocked(sleep).mock.calls.map(([delay]) => delay)).toEqual([200, 1_200]);
  } finally {
    vi.useRealTimers();
  }
});

async function collect(pages: string[][]) {
  const items: string[] = [];
  const load = async () => pages.shift() ?? [];
  for await (const page of readPages(2, (item) => item, load)) items.push(...page);
  return items;
}

test("翻页到不满一页为止，重叠的记录只算一次", async () => {
  expect(await collect([["a", "b"], ["b", "c"], ["c"], ["x"]])).toEqual(["a", "b", "c"]);
  expect(await collect([["a", "b"], []])).toEqual(["a", "b"]);
});

test("平台一直返回同一页时报错，不会无限循环", async () => {
  await expect(
    collect([
      ["a", "b"],
      ["a", "b"],
    ]),
  ).rejects.toThrow("无法取全");
});
