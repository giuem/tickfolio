import { z } from "zod";
import { Decimal, decimalString } from "../../decimal";
import { parseResponse, requestJson } from "../http";
import type { Context } from "../types";
import {
  type Bitget,
  type Credentials,
  ifOpened,
  ORIGIN,
  type Page,
  type Range,
  time,
} from "./api";

export type Balance = { coin: string; quantity: Decimal };

/** BGUSD 没有行情，按 1:1 兑换 USDC。 */
const WRAPPED: Record<string, string> = { BGUSD: "USDC" };
/** 代币化股票的币种是 rNVDA，交易对却是 RNVDAUSDT，所以统一成大写。 */
export const symbolOf = (coin: string) => WRAPPED[coin.toUpperCase()] ?? coin.toUpperCase();

const tickers = z.object({
  data: z.array(z.object({ symbol: z.string(), lastPr: z.string().nullish() })),
});
export type PriceOf = (symbol: string) => Decimal | undefined;

/** 很多币只在 Bitget 上市，余额接口又不给估值，所以带上它自己的行情。USDT 按 1 美元算。 */
export async function loadPrices(ctx: Context<Credentials>): Promise<PriceOf> {
  const { body } = await requestJson(ctx, `${ORIGIN}/api/v2/spot/market/tickers`);
  const { data } = parseResponse(tickers, body, "Bitget 行情");
  const prices = new Map(data.map(({ symbol, lastPr }) => [symbol, lastPr]));
  return (symbol) => {
    if (symbol === "USDT" || symbol === "USD") return new Decimal(1);
    const price = decimalString.safeParse(prices.get(`${symbol}USDT`)).data;
    return price?.gt(0) ? price : undefined;
  };
}

const debt = z.object({ coin: z.string(), amount: decimalString, amountUsdt: decimalString });
const debts = z.object({ loanInfos: z.array(debt), pledgeInfos: z.array(debt) });

/** 质押借贷。质押物已经离开余额，借到的币在余额里，所以加上质押物，减去负债。 */
export async function loans({ get }: Bitget, path: string) {
  const { loanInfos, pledgeInfos } = await ifOpened(get(path, debts), {
    loanInfos: [],
    pledgeInfos: [],
  });
  return [
    ...pledgeInfos,
    ...loanInfos.map(({ coin, amount, amountUsdt }) => ({
      coin,
      amount: amount.neg(),
      amountUsdt: amountUsdt.neg(),
    })),
  ].map(({ coin, amount, amountUsdt }) => ({ coin, quantity: amount, usdt: amountUsdt }));
}

const eliteAssets = z.object({
  resultList: z.array(z.object({ productCoin: z.string(), holdingAmount: decimalString })),
});

/**
 * 链上精选的 BGUSD、BGSOL 和 BGBTC 本身是代币，文档没有说明余额里是否已经包含它们。
 * 只补上余额里不够的部分，这样既不会漏掉，也不会重复。
 */
export async function withElite({ get }: Bitget, path: string, balances: Balance[]) {
  const { resultList } = await ifOpened(get(path, eliteAssets), { resultList: [] });
  const total = (coin: string, items: Balance[]) =>
    Decimal.sum(0, ...items.filter((item) => item.coin === coin).map(({ quantity }) => quantity));
  const elite = resultList.map(({ productCoin, holdingAmount }) => ({
    coin: productCoin,
    quantity: holdingAmount,
  }));
  const missing = [...new Set(elite.map(({ coin }) => coin))].map((coin) => ({
    coin,
    quantity: total(coin, elite).minus(total(coin, balances)),
  }));
  return [...balances, ...missing.filter(({ quantity }) => quantity.gt(0))];
}

/** 权限代码对应的中文名称，去掉重复的。 */
export const labelsOf = (names: string[], labels: Record<string, string>) => [
  ...new Set(names.flatMap((name) => labels[name] ?? [])),
];

/** 一笔进出。流入为正，at 是余额变动的时刻。 */
export type Movement = { id: string; coin: string; amount: Decimal; at: number };

/** v3 改了几个字段的名称，含义不变。 */
const renamed = <T extends z.ZodType>(names: Record<string, string>, schema: T) =>
  z.preprocess((row) => {
    const fields = Object.entries(row ?? {});
    return Object.fromEntries(fields.map(([key, value]) => [names[key] ?? key, value]));
  }, schema);

const walletRecord = renamed(
  { createdTime: "cTime", updatedTime: "uTime" },
  z.object({
    orderId: z.string(),
    coin: z.string(),
    size: decimalString,
    status: z.string(),
    cTime: time,
    uTime: time,
  }),
);
const walletPage = z
  .array(walletRecord)
  .transform((rows) => ({ rows, next: rows.at(-1)?.orderId }));

/** 链上充值提现，以及和其他用户的内部转账。只算成功的，因为已经保存的记录不会撤销。 */
export async function wallet({ records }: Bitget, base: string, range: Range) {
  const read = (kind: "deposit" | "withdrawal") =>
    records(`${base}/${kind}-records`, walletPage, ({ orderId }) => orderId, range);
  const [deposits, withdrawals] = await Promise.all([read("deposit"), read("withdrawal")]);
  const succeeded = ({ status }: { status: string }) => status === "success";
  return [
    // 确认以后才到账，所以用更新时间。
    ...deposits.filter(succeeded).map(({ orderId, coin, size, uTime }) => ({
      id: `deposit:${orderId}`,
      coin,
      amount: size,
      at: uTime,
    })),
    // 提交时就扣款，所以用创建时间。size 已经包含手续费，fee 不用再减。
    ...withdrawals.filter(succeeded).map(({ orderId, coin, size, cTime }) => ({
      id: `withdrawal:${orderId}`,
      coin,
      amount: size.neg(),
      at: cTime,
    })),
  ];
}

export const transfer = renamed(
  { amount: "size", createdTime: "ts" },
  z.object({
    transferId: z.string(),
    newTransferId: z.string().nullish(),
    coin: z.string(),
    size: decimalString,
    status: z.string(),
    fromType: z.string(),
    toType: z.string(),
    fromUserId: z.string(),
    toUserId: z.string(),
    ts: time,
  }),
);
export type Transfer = z.infer<typeof transfer>;

/** 划转记录。钱从 tracks 之外转进来是流入，转出去是流出，两边都在里面时不算。 */
export async function transfers(
  { records }: Bitget,
  path: string,
  page: z.ZodType<Page<Transfer>>,
  range: Range,
  tracks: (userId: string, accountType: string) => boolean,
) {
  const read = (role: string) =>
    records(path, page, ({ transferId }) => transferId, range, { role }, 250);
  const rows = (await Promise.all([read("initiator"), read("receiver")])).flat();
  // 自己转给自己的，两种角色都能查到。经典账户的新编号和升级后 v3 返回的编号一致。
  const unique = new Map(rows.map((row) => [row.newTransferId || row.transferId, row]));
  return [...unique].flatMap(([id, row]): Movement[] => {
    if (row.status !== "Successful") return [];
    const into = tracks(row.toUserId, row.toType);
    const out = tracks(row.fromUserId, row.fromType);
    if (into === out) return [];
    const amount = into ? row.size : row.size.neg();
    return [{ id: `transfer:${id}`, coin: row.coin, amount, at: row.ts }];
  });
}

export const isTransfer = (type: string) => type.toLowerCase().includes("transfer");
