import type { z } from "zod";
import { RateLimitedError, TemporaryError } from "./errors";
import type { Context } from "./types";

const TIMEOUT = 20_000;
const DEFAULT_RETRY_AFTER = 60_000;

type HttpContext = Pick<Context<unknown>, "fetch"> & Partial<Pick<Context<unknown>, "signal">>;

/** 数字保留原文，避免大数和小数经过 number 时丢精度。 */
export function parseJson(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === "number" ? context!.source : value,
  );
}

function readRetryAfter(response: Response) {
  const header = response.headers.get("retry-after");
  const seconds = Number(header);
  if (header && Number.isFinite(seconds)) return new Date(Date.now() + seconds * 1000);
  const date = new Date(header ?? "");
  return Number.isNaN(date.getTime()) ? new Date(Date.now() + DEFAULT_RETRY_AFTER) : date;
}

/** 发出请求并返回响应文本。限流、超时和 5xx 转成对应的错误，其余状态交给调用方判断。 */
export async function requestText(ctx: HttpContext, url: URL | string, init: RequestInit = {}) {
  const { hostname } = new URL(url);
  const timeout = AbortSignal.timeout(TIMEOUT);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  let response: Response;
  let text: string;
  try {
    response = await ctx.fetch(url, { ...init, signal });
    text = await response.text();
  } catch (error) {
    // 错误信息只写域名。有的平台把令牌放在查询参数里。
    throw new TemporaryError(`连不上 ${hostname}。`, { cause: error });
  }
  // 币安在限流后继续请求时返回 418，表示 IP 被临时封禁。
  if (response.status === 429 || response.status === 418) {
    throw new RateLimitedError(`${hostname} 请求过于频繁。`, readRetryAfter(response));
  }
  if (response.status >= 500) {
    throw new TemporaryError(`${hostname} 暂时不可用（${response.status}）。`);
  }
  return { status: response.status, text };
}

export async function requestJson(ctx: HttpContext, url: URL | string, init?: RequestInit) {
  const { status, text } = await requestText(ctx, url, init);
  try {
    return { status, body: parseJson(text) };
  } catch {
    throw new TemporaryError(`${new URL(url).hostname} 返回了无法识别的内容（${status}）。`);
  }
}

/** 按 schema 解析平台响应。格式对不上时宁可失败，也不写入不完整的数据。 */
export function parseResponse<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const fields = result.error.issues.map((issue) => issue.path.join(".")).join("、");
  throw new TemporaryError(`${what}的返回格式和预期不同：${fields}`);
}
