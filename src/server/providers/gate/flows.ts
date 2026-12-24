import { z } from "zod";
import { type Decimal, decimalString } from "../../decimal";
import { TemporaryError } from "../errors";
import { readPages } from "../exchange/client";
import type { DateRange, ProviderCashFlow } from "../types";
import { type Gate, instrumentOf, isPoints } from "./client";
import { contractAccounts, isUnified } from "./positions";

const codes = (...groups: string[]) => new Set(groups.flatMap((group) => group.split(" ")));

/**
 * 现货流水里和外部的往来，编码含义见官方文档的“资产流水编码”。
 * 流水记录的就是余额的变化，所以提现手续费已经包含在内，撤销和退回也会抵消原来的那笔。
 */
const EXTERNAL = codes(
  "110 121 122 123 124 125 1907 1908 2650", // 充值
  "4 17 18 19 104 1901 1903 1905 1906 2651", // 提现、转给其他用户，以及取消和退回
  "110101 110102 5104 5105 5106", // 单独收取的提现手续费
  "301 302 303 304 305 308 309 310 311 312 313 314 315", // C2C
  "329 330 331 3701 3702 3703", // 用法币买卖
  "3018 3019 3020 3026 3027 3519 3520 190101 190301 190305 190306 190307", // 支付和礼品卡
  "106 801 802 803 804 805 806 807", // 用户之间的红包、打赏和捐款
  "1401 150215 150216 150217 150218 150219", // 主账户和子账户之间的划转
  // 下面这些去向没有余额接口，不在持仓里。不记的话，转出会算成亏损，转回会算成盈利。
  "3001 3008 3028 100202", // 支付和 TradFi
  "3201 3202 3203 3601 3602 3603 3604 3605 3606", // 跟单
  "1134 1135 1136 1203 1251 1253 1258", // Launchpad 和 Launchpool
  "160608 160609 160101 160102 160103 170101 170111 170112 170113 751 753", // 杠杆无忧和基金
);

/** 和合约、期权账户之间的划转，两边的流水成对出现。 */
const CONTRACT_TRANSFER = codes("701 702 703 704 1603 1604");

/** 交易、收益、费用，以及和已经计入的账户之间的往来。 */
const INTERNAL = codes(
  "101 102 151 131 132 2615 2616", // 现货和 OTC 交易
  "1301 1302 1307 1310 1311 1312 1322 1323", // 小额资产兑换
  "2601 2602 2603 2604 2605 2606 2609 2610 2611 2612 2613", // 闪兑
  "115 118 141 142 143 144 181 182 501 502 150101 150102 150401 150402", // 分叉、更名、合并和分红
  "903 913 915 917", // 点卡
  "1501 1502 1503 1504 100101 100102 130101 130102", // 订阅和零星费用
  "130111 130112 130113 130114 130115 130118 130119 2970 2971 2972 180101", // 新币认购
  "6001 6002 6003 6004 6005 6006 6007 6010 6011 6012 130103 130104 130105 130106 130107 130108", // Alpha
  "1701 1702 1703 2401 2402 2403 150210 150211", // 交易机器人
  "170201 170204", // 跨所账户
  "3151 3204 3205 3206 3607 3608 3609 210101 210102", // 跟单分红
  "601 602 605 606 616 675 676 659 660 670 671 672 682 683 685", // 杠杆和统一账户借款
  "120102 120101 401 402 403 404 405 3101 3104 3105 3120 3150 3801 140203 140204 140205 140206 140207 2614", // 奖励
  "109 162 164 166 191 3301 3321 3341 3381 3390 3410 4002 4009 4011 739", // 返佣
  "661 662 669 681 686 687 688 689 160301 160302 160303 160304 160401 160402 160406 110106", // 余币宝
  "2001 2004 160201 160202 911 912", // 双币和定投
  "635 640 641 642 643 644 645 646 647 648 649 655 656 657 658 696 697 160601 160602", // 质押借币
  "120103 160501 1174 1255 160104 170206 754", // 持币生息，以及各种产品的利息
  "1171 1173 1181 1184 1186 1191 1194 1196 160607", // 链上赚币
);

const DAY = 24 * 3_600;
/** 单次查询最多 30 天，而且 limit * (page - 1) 不能超过 10 万。 */
const MAX_RANGE = 30 * DAY;
const BOOK_LIMIT = 1_000;
const MAX_PAGE = 101;

const bookEntry = z.object({
  id: z.string(),
  time: z.string().transform(Number),
  currency: z.string(),
  change: decimalString,
  code: z.string(),
});
type BookEntry = z.infer<typeof bookEntry>;

/** start 和 end 是秒，两端都包含。 */
async function readBook(gate: Gate, start: number, end: number): Promise<BookEntry[]> {
  const entries: BookEntry[] = [];
  let page = 0;
  // 没有写明 limit 的上限，所以读到空页才停。
  const pages = readPages<BookEntry>(
    1,
    ({ id }) => id,
    () => {
      page += 1;
      const query = { from: start, to: end, page, limit: BOOK_LIMIT };
      return gate.get("/spot/account_book", z.array(bookEntry), query);
    },
  );
  for await (const batch of pages) {
    entries.push(...batch);
    if (page < MAX_PAGE || batch.length === 0) continue;
    if (start >= end) throw new TemporaryError("Gate 的现货流水太多，无法取全。");
    const middle = Math.floor((start + end) / 2);
    return [...(await readBook(gate, start, middle)), ...(await readBook(gate, middle + 1, end))];
  }
  return entries;
}

/** 现货账户的流水。开通统一账户后，它就是统一账户的流水。 */
async function spotBook(gate: Gate, from: number, to: number) {
  const entries: BookEntry[] = [];
  const end = Math.floor(to / 1000);
  for (let start = Math.floor(from / 1000); start <= end; start += MAX_RANGE) {
    entries.push(...(await readBook(gate, start, Math.min(start + MAX_RANGE - 1, end))));
  }
  return entries.filter(({ currency }) => !isPoints(currency));
}

interface Transfer {
  id: string;
  time: number;
  currency: string;
  change: Decimal;
}

const contractEntry = z.object({
  time: z.string().transform((seconds) => Math.round(Number(seconds) * 1000)),
  change: decimalString,
  balance: decimalString,
});

async function contractTransfers(gate: Gate, path: string, from: number, to: number) {
  return gate.list(
    `${path}/account_book`,
    contractEntry,
    ({ time, change, balance }) => `${time}:${change.toString()}:${balance.toString()}`,
    { type: "dnw", from: Math.floor(from / 1000), to: Math.floor(to / 1000) },
    (page) => ({ offset: (page - 1) * 100 }),
  );
}

/** 同一笔划转在两边的流水几乎同时出现，这里留足余量。 */
const PAIR_WINDOW = 60_000;

/** 去掉金额相反的一对。 */
function withoutPairs(transfers: Transfer[]) {
  const rest: Transfer[] = [];
  for (const transfer of transfers.toSorted((a, b) => a.time - b.time)) {
    const match = rest.findIndex(
      ({ time, change }) =>
        change.plus(transfer.change).isZero() && transfer.time - time <= PAIR_WINDOW,
    );
    if (match >= 0) rest.splice(match, 1);
    else rest.push(transfer);
  }
  return rest;
}

/**
 * 直接转进或转出合约账户、没有经过现货的钱，例如主账户转到子账户的合约账户。
 * 不成对的两边都记：即使配对失败，一正一负相加仍然是零，不会算错收益。
 */
async function directTransfers(gate: Gate, book: BookEntry[], from: number, to: number) {
  const accounts = await contractAccounts(gate, await isUnified(gate));
  const transfers = accounts
    .filter(({ merged }) => !merged)
    .map(async ({ path, currency, codes: own }) => {
      const recorded = await contractTransfers(gate, path, from, to);
      return withoutPairs([
        ...book
          .filter((entry) => entry.currency === currency && own.includes(entry.code))
          .map((entry) => ({ ...entry, id: `spot:${entry.id}` })),
        ...recorded.map(({ time, change, balance }) => ({
          id: `${path.slice(1)}:${time}:${change.toString()}:${balance.toString()}`,
          time,
          currency,
          change,
        })),
      ]);
    });
  // 刚发生的划转，另一边的流水可能还没出来。留到下次更新再判断，因为记错了不会撤销。
  return (await Promise.all(transfers)).flat().filter(({ time }) => time <= to - PAIR_WINDOW);
}

export async function loadCashFlows(gate: Gate, { from, to }: DateRange) {
  // 往前多读一点，避免一对划转只读到后一半。
  const start = from.getTime() - PAIR_WINDOW;
  const book = await spotBook(gate, start, to.getTime());
  const direct = await directTransfers(gate, book, start, to.getTime());
  const external: Transfer[] = book
    .filter(({ code }) => EXTERNAL.has(code))
    .map((entry) => ({ ...entry, id: `spot:${entry.id}` }));
  return [...external, ...direct]
    .map(({ id, time, currency, change }): ProviderCashFlow => ({
      externalId: id,
      occurredAt: new Date(time),
      instrument: instrumentOf(currency),
      amount: change,
    }))
    .filter(({ occurredAt, amount }) => occurredAt > from && occurredAt <= to && !amount.isZero());
}

const REVIEW_DAYS = 7;

/** 文档没有写清楚或新增的流水编码可能是出入金，提醒用户。 */
export async function bookWarnings(gate: Gate, now: Date) {
  const counts = new Map<string, number>();
  const since = now.getTime() - REVIEW_DAYS * DAY * 1000;
  for (const { code, change } of await spotBook(gate, since, now.getTime())) {
    const known = EXTERNAL.has(code) || CONTRACT_TRANSFER.has(code) || INTERNAL.has(code);
    if (!known && !change.isZero()) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts].map(
    ([code, count]) =>
      `最近 ${REVIEW_DAYS} 天有 ${count} 笔编码为 ${code} 的现货流水，不确定是不是出入金，没有计入。`,
  );
}
