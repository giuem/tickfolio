import { expect, test } from "vite-plus/test";
import { z } from "zod";
import { decimalString } from "../decimal";
import { RateLimitedError, TemporaryError } from "./errors";
import { parseJson, parseResponse, requestJson } from "./http";
import { describeProvider, replay } from "./testing";
import { CredentialsError } from "./errors";
import type { PositionProvider } from "./types";

test("数字原样保留，不丢精度", () => {
  const body = parseJson('{"qty":12345678901234567890.123456789,"list":[0.10,1e-7],"ok":true}');
  const schema = z.object({ qty: decimalString, list: z.array(decimalString), ok: z.boolean() });
  const parsed = parseResponse(schema, body, "余额");
  expect(parsed.qty.toString()).toBe("12345678901234567890.123456789");
  expect(parsed.list.map(String)).toEqual(["0.1", "0.0000001"]);
});

test("限流时使用平台要求的等待时间", async () => {
  const at = new Date(Date.now() + 3_600_000);
  const cases = [
    { status: 429, header: "120", expected: Date.now() + 120_000 },
    { status: 429, header: at.toUTCString(), expected: at.getTime() },
    { status: 418, header: "120", expected: Date.now() + 120_000 },
  ];
  for (const { status, header, expected } of cases) {
    const { fetch } = replay({
      "GET api.example/x": { status, headers: { "retry-after": header }, body: "" },
    });
    const error = await requestJson({ fetch }, "https://api.example/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(Math.abs((error as RateLimitedError).retryAt.getTime() - expected)).toBeLessThan(2_000);
  }
});

test("错误信息不包含请求参数里的令牌", async () => {
  const { fetch } = replay({});
  const error = await requestJson({ fetch }, "https://api.example/x?token=secret-token").catch(
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(TemporaryError);
  expect((error as Error).message).not.toContain("secret-token");
});

const balance = z.object({ code: z.string(), data: z.array(z.object({ qty: decimalString })) });
/** 用共用检查自己测一遍，确认它对写得正确的 provider 不误报。 */
const sample: PositionProvider<{ apiKey: string }> = {
  id: "sample",
  name: "示例平台",
  auth: { type: "fields", schema: z.object({ apiKey: z.string() }), fields: [] },
  schedule: { every: 60, minInterval: 1 },
  async fetchPositions(ctx) {
    const load = async (path: string) => {
      const { body } = await requestJson(ctx, `https://api.example/${path}`);
      if ((body as { code?: string }).code === "401") throw new CredentialsError("key 已失效。");
      return parseResponse(balance, body, "余额").data;
    };
    const parts = await Promise.all([load("spot"), load("earn")]);
    const instrument = { kind: "crypto", symbol: "BTC", name: "BTC", currency: "USD" } as const;
    return { positions: parts.flat().map((item) => ({ instrument, quantity: item.qty })) };
  },
};

describeProvider(sample, {
  credentials: { apiKey: "sample-api-key" },
  replies: {
    "GET api.example/spot": { code: "0", data: [{ qty: "1.5" }] },
    "GET api.example/earn": { code: "0", data: [{ qty: "0.5" }] },
  },
  accountIds: [],
  expected: { "crypto:BTC": "2" },
  credentialsRejected: { body: { code: "401" } },
  rateLimited: { status: 429, body: "" },
});
