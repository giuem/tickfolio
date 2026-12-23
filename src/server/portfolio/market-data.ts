import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { fxRates, instruments, prices, splits } from "../db/schema";
import { Decimal } from "../decimal";
import { mapAmounts, type Amounts } from "./calculate";

interface Quote {
  price: Decimal;
  currency: string;
  asOf: Date;
}

/** 按日期排好的序列。 */
class Series<T> {
  readonly #days: string[] = [];
  readonly #values: T[] = [];

  push(day: string, value: T) {
    this.#days.push(day);
    this.#values.push(value);
  }

  /** 当天或之前最近的一个。更早的都没有时用之后最早的，不能当成 0。 */
  at(day: string): T | undefined {
    let low = 0;
    let high = this.#days.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#days[middle]! <= day) low = middle + 1;
      else high = middle;
    }
    return this.#values[Math.max(low - 1, 0)];
  }
}

function group<K, T>(entries: Iterable<{ key: K; day: string; value: T }>) {
  const groups = new Map<K, Series<T>>();
  for (const { key, day, value } of entries) {
    const series = groups.get(key) ?? new Series<T>();
    series.push(day, value);
    groups.set(key, series);
  }
  return groups;
}

export interface Holding {
  instrumentId: number;
  quantity: Decimal | null;
  amount: Decimal | null;
  amountCurrency: string | null;
}

/** 金额保留 8 位小数。每日的流入和收益由金额相减得到，所以舍入不影响恒等式。 */
const SCALE = 8;

/** 一段时间内估值需要的价格、汇率和拆股。 */
export class MarketData {
  private constructor(
    private readonly today: string,
    private readonly cash: Map<number, string>,
    private readonly closes: Map<number, Series<Quote>>,
    private readonly latest: Map<number, Quote>,
    private readonly rates: Map<string, Series<Decimal>>,
    private readonly splits: Map<number, { effectiveAt: Date; ratio: Decimal }[]>,
  ) {}

  static async load(tx: Transaction, ids: number[], from: string, today: string) {
    const held = ids.length > 0 ? ids : [-1];
    // from 当天可能没有价格，所以从它之前最近的一条开始取。
    const priceStart = sql`coalesce((
      select max(earlier.date) from prices earlier
      where earlier.instrument_id = ${prices.instrumentId}
        and not earlier.is_latest and earlier.date <= ${from}
    ), '-infinity')`;
    const rateStart = sql`coalesce((
      select max(earlier.date) from fx_rates earlier
      where earlier.currency = ${fxRates.currency} and earlier.date <= ${from}
    ), '-infinity')`;
    const cashRows = await tx
      .select({ id: instruments.id, symbol: instruments.symbol })
      .from(instruments)
      .where(and(inArray(instruments.id, held), eq(instruments.kind, "cash")));
    const priceRows = await tx
      .select()
      .from(prices)
      .where(
        and(
          inArray(prices.instrumentId, held),
          sql`(${prices.isLatest} or ${prices.date} >= ${priceStart})`,
        ),
      )
      .orderBy(asc(prices.date));
    const rateRows = await tx
      .select()
      .from(fxRates)
      .where(sql`${fxRates.date} >= ${rateStart}`)
      .orderBy(asc(fxRates.date));
    const splitRows = await tx
      .select()
      .from(splits)
      .where(and(inArray(splits.instrumentId, held), gt(splits.ratio, "0")));

    const toQuote = (row: (typeof priceRows)[number]) => ({
      price: new Decimal(row.price),
      currency: row.currency,
      asOf: row.asOf,
    });
    const splitsOf = new Map<number, { effectiveAt: Date; ratio: Decimal }[]>();
    for (const { instrumentId, effectiveAt, ratio } of splitRows) {
      const list = splitsOf.get(instrumentId) ?? [];
      list.push({ effectiveAt, ratio: new Decimal(ratio) });
      splitsOf.set(instrumentId, list);
    }
    return new MarketData(
      today,
      new Map(cashRows.map((row) => [row.id, row.symbol])),
      group(
        priceRows
          .filter((row) => !row.isLatest)
          .map((row) => ({ key: row.instrumentId, day: row.date, value: toQuote(row) })),
      ),
      new Map(
        priceRows.filter((row) => row.isLatest).map((row) => [row.instrumentId, toQuote(row)]),
      ),
      group(
        rateRows.map((row) => ({
          key: row.currency,
          day: row.date,
          value: new Decimal(row.perUsd),
        })),
      ),
      splitsOf,
    );
  }

  /** 今天用最新价，过去的日子用当天零点前最近的收盘价。 */
  quote(instrumentId: number, day: string): Quote | undefined {
    const close = this.closes.get(instrumentId)?.at(day);
    const latest = this.latest.get(instrumentId);
    if (!close) return latest;
    return day >= this.today && latest && latest.asOf > close.asOf ? latest : close;
  }

  /** 换算成三种显示货币。缺少汇率时返回 undefined。 */
  convert(amount: Decimal, currency: string, day: string): Amounts | undefined {
    const perUsd = (code: string) =>
      code === "USD" ? new Decimal(1) : this.rates.get(code)?.at(day);
    const source = perUsd(currency);
    const [cny, hkd] = [perUsd("CNY"), perUsd("HKD")];
    if (!source || !cny || !hkd) return undefined;
    const targets = { USD: new Decimal(1), CNY: cny, HKD: hkd };
    return mapAmounts((code) =>
      (code === currency ? amount : amount.times(targets[code]).div(source)).toDecimalPlaces(SCALE),
    );
  }

  /** takenAt 是数量对应的时刻。数量和价格隔着拆股时，把数量换算到价格那一边。 */
  value(holding: Holding, takenAt: Date, day: string): Amounts | undefined {
    const { instrumentId, quantity } = holding;
    if (quantity === null) {
      return this.convert(holding.amount!, holding.amountCurrency!, day);
    }
    const cash = this.cash.get(instrumentId);
    if (cash) return this.convert(quantity, cash, day);
    const quote = this.quote(instrumentId, day);
    if (!quote) return undefined;
    const adjusted = this.#adjustForSplits(instrumentId, quantity, takenAt, quote.asOf);
    return this.convert(adjusted.times(quote.price), quote.currency, day);
  }

  #adjustForSplits(instrumentId: number, quantity: Decimal, from: Date, to: Date) {
    let adjusted = quantity;
    for (const { effectiveAt, ratio } of this.splits.get(instrumentId) ?? []) {
      if (from < effectiveAt && effectiveAt <= to) adjusted = adjusted.times(ratio);
      if (to < effectiveAt && effectiveAt <= from) adjusted = adjusted.div(ratio);
    }
    return adjusted;
  }
}
