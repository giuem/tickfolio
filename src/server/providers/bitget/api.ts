import { createHmac } from "node:crypto";
import { z } from "zod";
import { createClient, type Exchange, ExchangeError, readPages } from "../exchange/client";
import { parseResponse, requestJson } from "../http";
import type { Context } from "../types";

export const ORIGIN = "https://api.bitget.com";
const PAGE_SIZE = 100;
export const DAY = 24 * 3_600_000;

const text = z.string().trim().min(1);
export const credentials = z.object({ apiKey: text, secretKey: text, passphrase: text });
export type Credentials = z.infer<typeof credentials>;

const errorBody = z.object({ code: z.string(), msg: z.string().default("") });
export const time = z.string().regex(/^\d+$/).transform(Number);
const timeBody = z.object({ data: z.object({ serverTime: time }) });

export const bitgetExchange: Exchange<Credentials> = {
  name: "Bitget",
  // 大多数接口每秒最多 10 次。
  interval: 120,
  sign(url, now, { apiKey, secretKey, passphrase }) {
    const timestamp = `${now.getTime()}`;
    const payload = `${timestamp}GET${url.pathname}${url.search}`;
    return {
      "ACCESS-KEY": apiKey,
      "ACCESS-SIGN": createHmac("sha256", secretKey).update(payload).digest("base64"),
      "ACCESS-TIMESTAMP": timestamp,
      "ACCESS-PASSPHRASE": passphrase,
    };
  },
  async serverTime(ctx) {
    const { body } = await requestJson(ctx, `${ORIGIN}/api/v2/public/time`);
    return parseResponse(timeBody, body, "Bitget 时间").data.serverTime;
  },
  readError(body) {
    const { data } = errorBody.safeParse(body);
    return data && data.code !== "00000" ? { code: data.code, message: data.msg } : undefined;
  },
  rejections: {
    "429": "rate",
    "25004": "rate",
    "25620": "permission",
    "40000": "region",
    "40005": "clock",
    "40006": "key",
    "40008": "clock",
    "40009": "key",
    "40012": "key",
    "40014": "permission",
    "40018": "ip",
    "40025": "permission",
    "40036": "key",
    "40037": "key",
    "40038": "ip",
    "40041": "key",
    "40100": "region",
    "40103": "region",
    "40104": "region",
    "40111": "region",
  },
};

/** 经典账户调用统一账户的接口时返回这些错误码。 */
const CLASSIC = new Set(["25245", "40084"]);
/** 没有开通这个产品，或者子账户不能使用它。40054 是查到的数据为空，例如从来没有借贷过。 */
const NOT_OPENED = new Set([
  "40048",
  "40054",
  "40061",
  "40068",
  "40807",
  "45019",
  "50015",
  "50021",
]);

const hasCode = (error: unknown, codes: Set<string>) =>
  error instanceof ExchangeError && codes.has(error.code);

export async function ifOpened<T, F>(request: Promise<T>, fallback: F) {
  try {
    return await request;
  } catch (error) {
    if (hasCode(error, NOT_OPENED)) return fallback;
    throw error;
  }
}

type Query = Record<string, string>;
/** 起止时间，单位是毫秒，两端都包含。 */
export type Range = { from: number; to: number };
export type Page<T> = { rows: T[]; next?: string };

function connect(ctx: Context<Credentials>) {
  const send = createClient(bitgetExchange, ctx);

  async function get<T>(path: string, data: z.ZodType<T>, query: Query = {}, interval?: number) {
    const url = new URL(path, ORIGIN);
    url.search = new URLSearchParams(query).toString();
    const body = await send(url, interval);
    return parseResponse(z.object({ data }), body, `Bitget 接口 ${path} `).data;
  }

  /** 读完一段时间内的记录。接口限制每次查询的时间跨度，所以先按 span 切分，再逐页读取。 */
  async function records<T>(
    path: string,
    page: z.ZodType<Page<T>>,
    idOf: (row: T) => string,
    { from, to, span = 30 * DAY }: Range & { span?: number },
    query: Query = {},
    interval?: number,
  ) {
    const cursor = path.startsWith("/api/v3/") ? "cursor" : "idLessThan";
    const readWindow = async (start: number) => {
      const range = { startTime: `${start}`, endTime: `${Math.min(start + span - 1, to)}` };
      const rows: T[] = [];
      let next: string | undefined;
      const pages = readPages<T>(PAGE_SIZE, idOf, async (last) => {
        if (last && !next) return [];
        const position = next ? { [cursor]: next } : {};
        const params = { ...query, ...range, limit: `${PAGE_SIZE}`, ...position };
        const result = await get(path, page, params, interval);
        next = result.next;
        return result.rows;
      });
      for await (const fresh of pages) rows.push(...fresh);
      return rows;
    };
    const starts: number[] = [];
    for (let start = from; start <= to; start += span) starts.push(start);
    return (await Promise.all(starts.map(readWindow))).flat();
  }

  return { get, records };
}

export type Bitget = ReturnType<typeof connect>;

const unifiedKey = z.object({
  userId: z.string(),
  permType: z.string(),
  permissions: z.array(z.string()),
  regisTime: time,
});
const classicKey = z.object({ userId: z.string(), authorities: z.array(z.string()) });

/** 统一账户的 key 只能用 v3 接口，经典账户的只能用 v2 接口。 */
async function openAccount(ctx: Context<Credentials>) {
  const api = connect(ctx);
  try {
    const key = await api.get("/api/v3/account/info", unifiedKey);
    return { api, unified: true as const, key };
  } catch (error) {
    if (!hasCode(error, CLASSIC)) throw error;
    const key = await api.get("/api/v2/spot/account/info", classicKey);
    return { api, unified: false as const, key };
  }
}

type Account = Awaited<ReturnType<typeof openAccount>>;
export type Unified = Extract<Account, { unified: true }>;
export type Classic = Extract<Account, { unified: false }>;

const accounts = new WeakMap<object, Promise<Account>>();

/** 同一次更新只查一次。经典账户的这个接口每秒只能用 1 次，查两次会被限流。 */
export function accountOf(ctx: Context<Credentials>) {
  const account = accounts.get(ctx) ?? openAccount(ctx);
  accounts.set(ctx, account);
  return account;
}
