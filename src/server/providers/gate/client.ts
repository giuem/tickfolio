import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { TemporaryError } from "../errors";
import { createClient, type Exchange, ExchangeError, readPages } from "../exchange/client";
import { currencyRef } from "../exchange/currency";
import { parseResponse, requestJson } from "../http";
import type { Context, InstrumentRef } from "../types";

const ORIGIN = "https://api.gateio.ws";
/** 文档写明的默认条数。多数接口没有写上限，再大可能不生效。 */
const PAGE_SIZE = 100;

const text = z.string().trim().min(1);
export const credentials = z.object({ apiKey: text, secretKey: text });
export type Credentials = z.infer<typeof credentials>;

const EMPTY_BODY = createHash("sha512").update("").digest("hex");
const timeBody = z.object({ server_time: z.string().transform(Number) });
const labelBody = z.object({ label: text, message: z.string().default("") });
/** 定期理财出错时状态码也是 200，要看 code。 */
const codeBody = z.object({ code: text, message: z.string().default("") });

export const gateExchange: Exchange<Credentials> = {
  name: "Gate",
  // 用到的接口里最严的是 10 秒 80 次，其余至少 150 次。
  interval: 125,
  sign(url, now, { apiKey, secretKey }) {
    const timestamp = `${Math.floor(now.getTime() / 1000)}`;
    const query = url.search.slice(1);
    const payload = ["GET", url.pathname, query, EMPTY_BODY, timestamp].join("\n");
    return {
      KEY: apiKey,
      SIGN: createHmac("sha512", secretKey).update(payload).digest("hex"),
      Timestamp: timestamp,
    };
  },
  async serverTime(ctx) {
    const { body } = await requestJson(ctx, `${ORIGIN}/api/v4/spot/time`);
    return parseResponse(timeBody, body, "Gate 时间").server_time;
  },
  readError(body) {
    const labelled = labelBody.safeParse(body).data;
    if (labelled) return { code: labelled.label, message: labelled.message };
    const coded = codeBody.safeParse(body).data;
    return coded && coded.code !== "0" ? coded : undefined;
  },
  rejections: {
    INVALID_KEY: "key",
    INVALID_CREDENTIALS: "key",
    INVALID_SIGNATURE: "key",
    FORBIDDEN: "permission",
    IP_FORBIDDEN: "ip",
    REQUEST_EXPIRED: "clock",
  },
};

type Query = Record<string, string | number>;

export function connect(ctx: Context<Credentials>) {
  const send = createClient(gateExchange, ctx);

  async function get<T>(path: string, schema: z.ZodType<T>, query: Query = {}) {
    const url = new URL(`/api/v4${path}`, ORIGIN);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, `${value}`);
    return parseResponse(schema, await send(url), `Gate 接口 ${path} `);
  }

  return {
    get,
    /** 从来没有用过某种合约时，账户还不存在，返回 undefined。 */
    async getContractAccount<T>(path: string, schema: z.ZodType<T>) {
      try {
        return await get(path, schema);
      } catch (error) {
        if (error instanceof ExchangeError && error.code === "USER_NOT_FOUND") return undefined;
        throw error;
      }
    },
    /** 读取全部页。at 返回第几页对应的查询参数，默认用 page。 */
    async list<T>(
      path: string,
      item: z.ZodType<T>,
      idOf: (item: T) => string,
      query: Query = {},
      at: (page: number) => Query = (page) => ({ page }),
    ) {
      const items: T[] = [];
      let page = 0;
      const pages = readPages(PAGE_SIZE, idOf, () => {
        page += 1;
        return get(path, z.array(item), { ...query, ...at(page), limit: PAGE_SIZE });
      });
      for await (const batch of pages) items.push(...batch);
      return items;
    },
  };
}

export type Gate = ReturnType<typeof connect>;

/** 每页带总条数的接口。每页条数由平台决定，所以按总数判断有没有取全。 */
export async function readAll<T>(load: (page: number) => Promise<{ list: T[]; total: number }>) {
  const items: T[] = [];
  for (let page = 1; ; page += 1) {
    const { list, total } = await load(page);
    items.push(...list);
    if (items.length >= total) return items;
    if (list.length === 0) throw new TemporaryError("Gate 返回的条数比总数少，无法取全记录。");
  }
}

/** 质押凭证，不能交易，没有行情。和原币的兑换率目前相差不到 0.1%，按 1:1 算。 */
const VOUCHERS: Record<string, string> = {
  GT2: "GT",
  SOL2: "SOL",
  ETH2: "ETH",
  GTXRP: "XRP",
  GTDOGE: "DOGE",
  GTADA: "ADA",
};

export function instrumentOf(currency: string): InstrumentRef {
  // Gate 的 CAD 是代币 Caduceus Protocol，不是加元。
  if (currency === "CAD") {
    return { kind: "crypto", symbol: currency, name: "Caduceus Protocol", currency: "USD" };
  }
  return currencyRef(VOUCHERS[currency] ?? currency);
}

/** 点卡只能抵手续费，不算资产。 */
export const isPoints = (currency: string) => currency === "POINT";
