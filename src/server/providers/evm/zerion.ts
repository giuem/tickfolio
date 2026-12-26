import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { decimalString } from "../../decimal";
import { CredentialsError, RateLimitedError, TemporaryError } from "../errors";
import { parseResponse, requestJson } from "../http";
import type { Context, DailyQuota } from "../types";

const ORIGIN = "https://api.zerion.io";
/** 免费版每秒最多 3 次。贴着上限发时，网络稍有快慢就会超，所以每秒只发 2 次。 */
const INTERVAL = 500;
/** 被限流后最多再试几次，每次等的时间加倍，从 1 秒开始。 */
const THROTTLE_RETRIES = 5;
/** 要等得比这更久时不在这次更新里等，留到以后再试。 */
const MAX_THROTTLE_DELAY = 30_000;
/** 第一次查询一个地址时，Zerion 要先整理数据，文档说一般 10 秒。 */
const NOT_READY_DELAY = 10_000;
const MIN_DELAY = 5_000;
const READY_TIMEOUT = 2 * 60_000;

const implementation = z.object({
  chain_id: z.string(),
  /** 原生币是 null。缺少这一项时要报错，否则会被当成原生币，用上 ETH 的行情。 */
  address: z
    .string()
    .nullable()
    .transform((address) => address?.toLowerCase() ?? null),
});
const fungible = z.object({
  name: z.string(),
  symbol: z.string(),
  implementations: z.array(implementation),
});
export type Fungible = z.infer<typeof fungible>;

const related = z.object({ data: z.object({ id: z.string() }) });
const position = z.object({
  id: z.string(),
  attributes: z.object({
    // 出现新的类型时宁可失败，因为它可能是负债。
    position_type: z
      .enum(["wallet", "deposit", "staked", "locked", "reward", "investment", "loan"])
      .nullable(),
    protocol: z.string().nullish(),
    protocol_module: z.string().nullish(),
    group_id: z.string().nullish(),
    market_id: z.string().nullish(),
    quantity: z.object({ numeric: decimalString }),
    /** 负债也是正数。没有可靠价格时为空。 */
    value: decimalString.nullable(),
    price: decimalString.nullish(),
    fungible_info: fungible,
    flags: z.object({ displayable: z.boolean() }),
    application_metadata: z.object({ name: z.string().nullish() }).nullish(),
    /** 钱包里代表这个仓位的凭证，例如 aToken、LP 代币。 */
    receipt: z.object({ fungible_info: fungible.nullish() }).nullish(),
    /** 替钱包持有这个仓位的合约。 */
    proxy: z
      .object({ address: z.string().transform((address) => address.toLowerCase()) })
      .nullish(),
  }),
  relationships: z.object({ chain: related, fungible: related }),
});
export type ZerionPosition = z.infer<typeof position>;

const positionsBody = z.object({
  // 文档说持仓不分页。万一以后分页，要报错，不能只取第一页。
  links: z.object({ next: z.null().optional() }),
  data: z.array(position),
});
const portfolioBody = z.object({
  data: z.object({ attributes: z.object({ total: z.object({ positions: decimalString }) }) }),
});

/** 当天的额度。DeFi 查询另有上限，响应里没有。 */
function readDaily({ headers }: Response, keyId: string): DailyQuota | undefined {
  const [limit, remaining, reset] = ["Limit", "Remaining", "Reset"].map((name) =>
    Number(headers.get(`RateLimit-Org-Day-${name}`) ?? NaN),
  ) as [number, number, number];
  if (!(limit > 0 && remaining >= 0 && reset >= 0)) return undefined;
  const now = Date.now();
  return {
    keyId,
    limit,
    remaining,
    resetsAt: new Date(now + reset * 1000).toISOString(),
    readAt: new Date(now).toISOString(),
  };
}

/** 额度用完时，等到重置的时刻。FreeOrgIP 是免费版按 IP 计算的每日额度。 */
function readQuota({ headers }: Response, { retryAt }: RateLimitedError, daily?: DailyQuota) {
  const resets = ["Org-Day", "Org-Month", "FreeOrgIP"].flatMap((limit) => {
    const remaining = headers.get(`RateLimit-${limit}-Remaining`);
    const seconds = Number(headers.get(`RateLimit-${limit}-Reset`));
    return remaining === "0" && seconds > 0 ? [Date.now() + seconds * 1000] : [];
  });
  if (resets.length === 0) return undefined;
  return new RateLimitedError(
    "这个 Zerion API key 的额度用完了，重置后会继续更新。",
    new Date(Math.max(retryAt.getTime(), ...resets)),
    daily,
  );
}

/** 只是请求太快时，要等多少毫秒。文档说同一个地址查得太密也会这样。 */
function throttleDelay({ headers }: Response, attempt: number) {
  const seconds = ["RateLimit-Org-Second-Reset", "Retry-After"].map(
    (name) => Number(headers.get(name)) || 0,
  );
  return Math.max(1_000 * 2 ** attempt, ...seconds.map((value) => value * 1_000));
}

/**
 * 每个 key 的排队情况。几个钱包常常用同一个 key，要一起排队，被限流时也一起停下。
 * readyAt 是下一个空位，resumeAt 是限流结束的时刻，quota 是最近一次响应里的额度。
 */
const queues = new Map<string, { readyAt: number; resumeAt: number; quota?: DailyQuota }>();

export function connect(ctx: Context<{ apiKey: string }>) {
  const token = Buffer.from(`${ctx.credentials.apiKey}:`).toString("base64");
  const init = { headers: { accept: "application/json", authorization: `Basic ${token}` } };

  const keyId = createHash("sha256").update(token).digest("hex").slice(0, 16);
  const queue = queues.get(token) ?? { readyAt: 0, resumeAt: 0 };
  queues.set(token, queue);

  async function waitTurn() {
    for (;;) {
      const now = Date.now();
      const at = Math.max(now, queue.readyAt, queue.resumeAt);
      queue.readyAt = at + INTERVAL;
      if (at > now) await sleep(at - now, undefined, { signal: ctx.signal });
      // 等的时候别的请求被限流了，重新排队。
      if (queue.resumeAt <= at) return;
    }
  }

  /** 请求一次。数据还没准备好时，返回要等多少毫秒。被限流时返回 throttled，由队列负责等。 */
  async function send(url: URL, throttles: number) {
    await waitTurn();
    let response: Response | undefined;
    const observed = async (...args: Parameters<typeof fetch>) => {
      response = await ctx.fetch(...args);
      queue.quota = readDaily(response, keyId) ?? queue.quota;
      return response;
    };
    try {
      const reply = await requestJson({ fetch: observed, signal: ctx.signal }, url, init);
      // 文档说只有 NFT 接口返回 202。它的 data 是空的，绝不能当成没有持仓。
      return reply.status === 202 ? { retryIn: NOT_READY_DELAY } : reply;
    } catch (error) {
      if (response && error instanceof RateLimitedError) {
        const exhausted = readQuota(response, error, queue.quota);
        if (exhausted) throw exhausted;
        const delay = throttleDelay(response, throttles);
        if (throttles >= THROTTLE_RETRIES || delay > MAX_THROTTLE_DELAY) {
          throw new RateLimitedError(
            "Zerion 请求过于频繁，或者这个月的 DeFi 查询额度已经用完。",
            error.retryAt,
            queue.quota,
          );
        }
        queue.resumeAt = Math.max(queue.resumeAt, Date.now() + delay);
        return { throttled: true as const };
      }
      if (response?.status !== 503) throw error;
      const seconds = Number(response.headers.get("retry-after"));
      return { retryIn: seconds > 0 ? Math.max(seconds * 1000, MIN_DELAY) : NOT_READY_DELAY };
    }
  }

  /** wallet 是错误信息里对地址的称呼。地址本身不能写进日志。 */
  async function get<T>(
    path: string,
    query: Record<string, string>,
    schema: z.ZodType<T>,
    wallet: string,
  ) {
    const url = new URL(`/v1/evm/wallets/${path}`, ORIGIN);
    url.search = new URLSearchParams({ currency: "usd", ...query }).toString();
    for (let waited = 0, throttles = 0; ;) {
      const reply = await send(url, throttles);
      if ("throttled" in reply) {
        throttles += 1;
        continue;
      }
      if ("retryIn" in reply) {
        waited += reply.retryIn;
        if (waited > READY_TIMEOUT) {
          throw new TemporaryError(`Zerion 还没有准备好${wallet}的数据，稍后会重试。`);
        }
        await sleep(reply.retryIn, undefined, { signal: ctx.signal });
        continue;
      }
      const { status, body } = reply;
      // 实测：key 不对时返回 401，没有认出 key 时返回 402，要求按次付费。
      if (status === 401 || status === 402) {
        throw new CredentialsError("Zerion 不接受这个 API key，可能填错了，或者已经删除、过期。");
      }
      if (status !== 200) {
        throw new TemporaryError(`Zerion 拒绝了${wallet}的查询（${status}）。`);
      }
      return parseResponse(schema, body, "Zerion ");
    }
  }

  return {
    /** 最近一次响应里的额度。 */
    quota: () => queue.quota,
    /** 一个地址在所有链上的代币和 DeFi 仓位，不含垃圾代币。 */
    async positions(address: string, wallet: string) {
      const query = { "filter[positions]": "no_filter", "filter[trash]": "only_non_trash" };
      return (await get(`${address}/positions/`, query, positionsBody, wallet)).data;
    },
    /** Zerion 自己算出的总额，单位是美元。 */
    async total(address: string, wallet: string) {
      const query = { "filter[positions]": "no_filter" };
      const { data } = await get(`${address}/portfolio`, query, portfolioBody, wallet);
      return data.attributes.total.positions;
    },
  };
}
