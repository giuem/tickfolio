import { isIP } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { CredentialsError, RateLimitedError, TemporaryError } from "../errors";
import { parseJson, requestText } from "../http";
import type { Context } from "../types";

/**
 * 请求被拒绝的原因。
 * key：凭证不对或已失效。permission：没有读取权限。ip：不在 key 的 IP 白名单里。
 * access：以上三种之一，平台没有说明是哪一种。
 * region：平台不服务这个地区。clock：时间戳偏差过大。rate：限流。
 */
export type Rejection = "key" | "permission" | "ip" | "access" | "region" | "clock" | "rate";

type PlatformError = { code: string; message: string };

export interface Exchange<C> {
  name: string;
  /** 同一接口两次请求的最短间隔，单位是毫秒。 */
  interval: number;
  /** 返回签名用的请求头。签名放在查询参数里的平台，直接改 url。 */
  sign(url: URL, now: Date, credentials: C): Record<string, string>;
  /** 平台时间，单位是毫秒。只在平台说时间戳不对时才查。 */
  serverTime(ctx: Context<C>): Promise<number>;
  /** 响应是错误时返回错误码和原文，否则返回 undefined。 */
  readError(body: unknown): PlatformError | undefined;
  /** 错误码对应的原因。没有列出的按临时故障处理。 */
  rejections: Record<string, Rejection>;
}

/** 平台返回了没有归类的错误码。个别接口用它表示“没有数据”，由调用方判断。 */
export class ExchangeError extends TemporaryError {
  constructor(
    message: string,
    readonly code: string,
    options: ErrorOptions,
  ) {
    super(message, options);
  }
}

class ClockError extends TemporaryError {}

const RATE_LIMIT_PAUSE = 60_000;

/** 平台在错误信息里写出了它看到的 IP 时，一起告诉用户。 */
function serverIp(message: string) {
  const ip = message.split(/[^\w.:]+/).find((word) => isIP(word));
  return ip ? `这台服务器的 IP（${ip}）` : "这台服务器的 IP ";
}

function toError(
  name: string,
  endpoint: string,
  reason: Rejection,
  { code, message }: PlatformError,
) {
  const options = { cause: `${code} ${message}` };
  switch (reason) {
    case "key":
      return new CredentialsError(
        `${name} 不接受这组 API key，可能填错了，或者已经删除、过期。`,
        options,
      );
    case "permission":
      return new CredentialsError(`${name} 的 API key 没有读取权限（${endpoint}）。`, options);
    case "access":
      return new CredentialsError(
        `${name} 拒绝了这组 API key。可能已经删除或过期，没有这个账户的读取权限（${endpoint}），或者${serverIp(message)}不在白名单里。`,
        options,
      );
    // 下面两种不用更换 key，处理好以后会自动恢复，所以不算凭证失效。
    case "ip":
      return new TemporaryError(
        `${serverIp(message)}不在 ${name} API key 的白名单里，请先加入。`,
        options,
      );
    case "region":
      return new TemporaryError(
        `${name} 拒绝了访问，它不向这台服务器或账户所在的地区提供服务（${endpoint}）。`,
        options,
      );
    case "clock":
      return new ClockError(`这台服务器的时间和 ${name} 相差太多，请校准时间。`, options);
    case "rate":
      return new RateLimitedError(
        `${name} 请求过于频繁。`,
        new Date(Date.now() + RATE_LIMIT_PAUSE),
      );
  }
}

/** 返回发送签名请求的函数。每次更新新建一个，间隔和时间偏差只在这次更新内有效。 */
export function createClient<C>(exchange: Exchange<C>, ctx: Context<C>) {
  const { name } = exchange;
  const readyAt = new Map<string, number>();
  let clockOffset: Promise<number> | undefined;

  async function waitTurn(endpoint: string, interval: number) {
    const now = Date.now();
    const at = Math.max(now, readyAt.get(endpoint) ?? 0);
    readyAt.set(endpoint, at + interval);
    if (at > now) await sleep(at - now, undefined, { signal: ctx.signal });
  }

  function readBody(status: number, text: string, endpoint: string) {
    const refused = { code: `${status}`, message: "" };
    let body: unknown;
    try {
      body = parseJson(text);
    } catch {
      // 防火墙按地区拦截时返回网页，不是平台自己的错误格式。
      if (status === 403 || status === 451) throw toError(name, endpoint, "region", refused);
      throw new TemporaryError(`${name} 返回了无法识别的内容（${status}）。`);
    }
    const error = exchange.readError(body) ?? (status >= 400 ? refused : undefined);
    if (!error) return body;
    const reason = status === 451 ? "region" : exchange.rejections[error.code];
    if (reason) throw toError(name, endpoint, reason, error);
    throw new ExchangeError(`${name} 返回错误 ${error.code}（${endpoint}）。`, error.code, {
      cause: error.message,
    });
  }

  async function send(url: URL, interval: number, method: "GET" | "POST") {
    await waitTurn(url.origin + url.pathname, interval);
    const now = new Date(Date.now() + ((await clockOffset) ?? 0));
    const signed = new URL(url);
    const headers = exchange.sign(signed, now, ctx.credentials);
    const { status, text } = await requestText(ctx, signed, { method, headers });
    return readBody(status, text, url.pathname);
  }

  /**
   * interval 用于比平台默认限流更严的接口。
   * 有的平台查询余额也用 POST，参数仍然放在 url 里。
   */
  return async (
    url: URL,
    interval = exchange.interval,
    method: "GET" | "POST" = "GET",
  ): Promise<unknown> => {
    try {
      return await send(url, interval, method);
    } catch (error) {
      if (!(error instanceof ClockError)) throw error;
      clockOffset ??= exchange.serverTime(ctx).then((time) => time - Date.now());
      return send(url, interval, method);
    }
  };
}

/**
 * 逐页读取，直到某一页不满。load 收到上一页的最后一条，用它算出下一页的位置。
 * 相邻两页可以重叠，重复的会去掉。
 */
export async function* readPages<T>(
  size: number,
  idOf: (item: T) => string,
  load: (last?: T) => Promise<T[]>,
) {
  const seen = new Set<string>();
  let last: T | undefined;
  for (;;) {
    const page = await load(last);
    const fresh = page.filter((item) => !seen.has(idOf(item)));
    for (const item of fresh) seen.add(idOf(item));
    yield fresh;
    if (page.length < size) return;
    if (fresh.length === 0) throw new TemporaryError("平台重复返回同一页，无法取全记录。");
    last = page.at(-1);
  }
}

/** key 带有多余权限时的提醒。permissions 是中文名称，例如“交易”“提币”。 */
export function warnPermissions(permissions: string[]) {
  if (permissions.length === 0) return [];
  return [`这个 API key 带有${permissions.join("和")}权限，建议换成只读的 key。`];
}
