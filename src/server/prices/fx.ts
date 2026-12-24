import { z } from "zod";
import { addDays, eachDay, toDay } from "../calendar";
import { Decimal, decimalString } from "../decimal";
import { parseResponse, requestJson } from "../providers/http";
import { tetherSources } from "./crypto";
import type { SourceContext } from "./types";

export interface FxRate {
  day: string;
  currency: string;
  perUsd: Decimal;
}

interface FxSource {
  id: string;
  load(ctx: SourceContext, from: string): Promise<FxRate[]>;
}

const frankfurterRates = z.object({
  rates: z.record(z.string(), z.record(z.string(), decimalString)),
});

/** 欧洲央行每个工作日公布一次。周末和节假日没有数据，沿用前一天的。 */
const frankfurter: FxSource = {
  id: "frankfurter",
  async load(ctx, from) {
    const url = `https://api.frankfurter.dev/v1/${from}..?base=USD`;
    const { body } = await requestJson(ctx, url);
    const { rates } = parseResponse(frankfurterRates, body, "Frankfurter 汇率");
    return Object.entries(rates).flatMap(([day, row]) =>
      Object.entries(row).map(([currency, perUsd]) => ({ day, currency, perUsd })),
    );
  },
};

/** 备用源每天一个文件，只补最近几天，并且只取券商账户里常见的货币。 */
const BACKUP_DAYS = 7;
const currencyApiRates = z.object({ usd: z.record(z.string(), decimalString) });

const currencyApi = (currencies: string[]): FxSource => ({
  id: "currency-api",
  async load(ctx, from) {
    // 当天的文件可能还没有发布，所以只取到昨天。
    const yesterday = addDays(toDay(ctx.now), -1);
    const start = [from, addDays(yesterday, 1 - BACKUP_DAYS)].toSorted().at(-1)!;
    const days = await Promise.all(
      eachDay(start, yesterday).map(async (day) => {
        const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${day}/v1/currencies/usd.min.json`;
        const { body } = await requestJson(ctx, url);
        const { usd } = parseResponse(currencyApiRates, body, "备用汇率");
        return currencies.map((currency) => ({
          day,
          currency,
          perUsd: usd[currency.toLowerCase()]!,
        }));
      }),
    );
    return days.flat();
  },
});

const PRECISION = 12;
const tether = tetherSources.map((source): FxSource => ({
  id: source.id,
  async load(ctx, from) {
    const days = await source.load(ctx, from);
    return days.map(({ day, price }) => ({
      day,
      currency: "USDT",
      perUsd: new Decimal(1).div(price).toDecimalPlaces(PRECISION),
    }));
  },
}));

/** 每组独立取数，组内按顺序尝试。probe 是用来判断历史汇率是否取全的货币。 */
export const fxSourceGroups = [
  {
    name: "法币",
    probe: "CNY",
    sources: [frankfurter, currencyApi("CNY HKD EUR GBP JPY SGD AUD CAD CHF".split(" "))],
  },
  { name: "USDT", probe: "USDT", sources: [...tether, currencyApi(["USDT"])] },
];
