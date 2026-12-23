import { z } from "zod";
import { startOfDay, toDay } from "../calendar";
import { decimalString, type Decimal } from "../decimal";
import { parseResponse, requestJson } from "../providers/http";
import type { Instrument, PriceHistory, PriceSource } from "./types";

const HOUR = 3_600_000;
/** 用代码识别场外基金，自定义的基金没有行情。 */
const isFund = ({ kind, market }: Instrument) => kind === "fund" && market === "CN";

function fromNavs(navs: { date: string; nav: Decimal }[], from: string): PriceHistory {
  const closes = navs
    .filter(({ date }) => date >= from)
    // 净值按当天 15 点的收盘价计算。
    .map(({ date, nav }) => ({
      day: date,
      price: nav,
      asOf: new Date(startOfDay(date).getTime() + 15 * HOUR),
    }))
    .toSorted((a, b) => (a.day < b.day ? -1 : 1));
  return { currency: "CNY", closes, latest: closes.at(-1) };
}

const daysSince = (from: string, now: Date) =>
  Math.ceil((now.getTime() - startOfDay(from).getTime()) / (24 * HOUR));

const danjuanNavs = z.object({
  data: z.object({ items: z.array(z.object({ date: z.string(), nav: decimalString })) }),
});

export const danjuan: PriceSource = {
  id: "danjuan",
  supports: isFund,
  async load(ctx, { symbol }, from) {
    const size = Math.max(daysSince(from, ctx.now), 10);
    const { body } = await requestJson(
      ctx,
      `https://danjuanfunds.com/djapi/fund/nav/history/${symbol}?size=${size}&page=1`,
      { headers: { "user-agent": "Mozilla/5.0" } },
    );
    const { items } = parseResponse(danjuanNavs, body, "蛋卷基金净值").data;
    return fromNavs(items, from);
  },
};

const PAGE_SIZE = 20;
const eastmoneyNavs = z.object({
  Data: z.object({
    LSJZList: z.array(z.object({ FSRQ: z.string(), DWJZ: z.string() })),
  }),
  TotalCount: z.string().transform(Number),
});

export const eastmoneyFund: PriceSource = {
  id: "eastmoney-fund",
  supports: isFund,
  async load(ctx, { symbol }, from) {
    const navs: { date: string; nav: Decimal }[] = [];
    for (let page = 1, pages = 1; page <= pages; page += 1) {
      const url = new URL("https://api.fund.eastmoney.com/f10/lsjz");
      url.search = new URLSearchParams({
        fundCode: symbol,
        pageIndex: String(page),
        pageSize: String(PAGE_SIZE),
        startDate: from,
        endDate: toDay(ctx.now),
      }).toString();
      const headers = { referer: "https://fundf10.eastmoney.com/" };
      const { body } = await requestJson(ctx, url, { headers });
      const parsed = parseResponse(eastmoneyNavs, body, "东方财富基金净值");
      pages = Math.ceil(parsed.TotalCount / PAGE_SIZE);
      for (const { FSRQ, DWJZ } of parsed.Data.LSJZList) {
        // 停牌等情况下当天没有净值。
        if (DWJZ) navs.push({ date: FSRQ, nav: decimalString.parse(DWJZ) });
      }
    }
    return fromNavs(navs, from);
  },
};
