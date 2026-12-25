import { and, asc, desc, eq, gt, inArray, lte } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import type { Transaction } from "../accounts/snapshots";
import { fxRates, instruments, prices, splits } from "../db/schema";
import { Decimal } from "../decimal";
import { mapAmounts, type Amounts, type DisplayCurrency } from "./calculate";
import { adjustForSplits, type Split } from "./splits";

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

/** 显示货币和这些货币的汇率，从 from 当天有效的那条开始。美元不用换算。 */
function loadRates(tx: Transaction, currencies: Iterable<string | null>, from: string) {
  const codes = new Set(["CNY", "HKD", ...currencies].filter((code) => code !== null));
  codes.delete("USD");
  const columns = { date: fxRates.date, currency: fxRates.currency, perUsd: fxRates.perUsd };
  const [first, ...rest] = [...codes].map((code) =>
    tx
      .select(columns)
      .from(fxRates)
      .where(and(eq(fxRates.currency, code), lte(fxRates.date, from)))
      .orderBy(desc(fxRates.date))
      .limit(1),
  );
  const after = tx
    .select(columns)
    .from(fxRates)
    .where(and(inArray(fxRates.currency, [...codes]), gt(fxRates.date, from)));
  return unionAll(after, first!, ...rest).orderBy(asc(fxRates.date));
}

interface Money {
  amount: Decimal;
  currency: string;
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
    private readonly splits: Map<number, Split[]>,
  ) {}

  /**
   * currencies 是现金和价格以外要换算的货币，例如只知道金额的持仓用的货币。
   * 汇率有几十种货币，每天都有，所以只取用得到的。只看价格、不换算时填 null。
   */
  static async load(
    tx: Transaction,
    ids: number[],
    from: string,
    today: string,
    currencies: Iterable<string | null> | null,
  ) {
    const held = ids.length > 0 ? ids : [-1];
    const cashRows = await tx
      .select({ id: instruments.id, symbol: instruments.symbol })
      .from(instruments)
      .where(and(inArray(instruments.id, held), eq(instruments.kind, "cash")));
    const columns = {
      instrumentId: prices.instrumentId,
      date: prices.date,
      price: prices.price,
      currency: prices.currency,
      isLatest: prices.isLatest,
      asOf: prices.asOf,
    };
    const isHeld = inArray(prices.instrumentId, held);
    const isClose = eq(prices.isLatest, false);
    // from 当天可能没有价格，所以还要它之前最近的一条。每个资产单独找，不用扫描全部历史。
    const before = tx
      .select(columns)
      .from(prices)
      .where(and(eq(prices.instrumentId, instruments.id), isClose, lte(prices.date, from)))
      .orderBy(desc(prices.date))
      .limit(1)
      .as("before");
    const priceRows = await unionAll(
      tx
        .select({
          instrumentId: before.instrumentId,
          date: before.date,
          price: before.price,
          currency: before.currency,
          isLatest: before.isLatest,
          asOf: before.asOf,
        })
        .from(instruments)
        .crossJoinLateral(before)
        .where(inArray(instruments.id, held)),
      tx
        .select(columns)
        .from(prices)
        .where(and(isHeld, isClose, gt(prices.date, from))),
      tx
        .select(columns)
        .from(prices)
        .where(and(isHeld, eq(prices.isLatest, true))),
    ).orderBy(asc(prices.date));
    const needed = currencies && [
      ...cashRows.map(({ symbol }) => symbol),
      ...priceRows.map(({ currency }) => currency),
      ...currencies,
    ];
    const rateRows = needed ? await loadRates(tx, needed, from) : [];
    const splitRows = await tx
      .select()
      .from(splits)
      .where(and(inArray(splits.instrumentId, held), gt(splits.ratio, "0")));

    const toQuote = (row: (typeof priceRows)[number]) => ({
      price: new Decimal(row.price),
      currency: row.currency,
      asOf: row.asOf,
    });
    const splitsOf = new Map<number, Split[]>();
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

  /** 返回换算成某种显示货币的函数。缺少任何一种显示货币的汇率时返回 undefined。 */
  private converter({ amount, currency }: Money, day: string) {
    const perUsd = (code: string) =>
      code === "USD" ? new Decimal(1) : this.rates.get(code)?.at(day);
    const source = perUsd(currency);
    const [cny, hkd] = [perUsd("CNY"), perUsd("HKD")];
    if (!source || !cny || !hkd) return undefined;
    const targets = { USD: new Decimal(1), CNY: cny, HKD: hkd };
    return (code: DisplayCurrency) =>
      (code === currency ? amount : amount.times(targets[code]).div(source)).toDecimalPlaces(SCALE);
  }

  /** 换算成一种显示货币。缺少汇率时返回 undefined。 */
  convert(money: Money, day: string, target: DisplayCurrency): Decimal | undefined {
    return this.converter(money, day)?.(target);
  }

  /** 按某天的价格值多少钱，没有换算。没有价格时返回 undefined。 */
  private worth(holding: Holding, takenAt: Date, day: string): Money | undefined {
    const { instrumentId, quantity } = holding;
    if (quantity === null) return { amount: holding.amount!, currency: holding.amountCurrency! };
    const cash = this.cash.get(instrumentId);
    if (cash) return { amount: quantity, currency: cash };
    const quote = this.quote(instrumentId, day);
    if (!quote) return undefined;
    const adjusted = this.quantityAt(instrumentId, quantity, takenAt, quote.asOf);
    return { amount: adjusted.times(quote.price), currency: quote.currency };
  }

  /** 用一种显示货币估值。takenAt 是数量对应的时刻，和价格隔着拆股时，把数量换算到价格那一边。 */
  value(holding: Holding, takenAt: Date, day: string, target: DisplayCurrency) {
    const worth = this.worth(holding, takenAt, day);
    return worth && this.convert(worth, day, target);
  }

  /** 用三种显示货币估值。页面只显示一种，用 value。 */
  values(holding: Holding, takenAt: Date, day: string): Amounts | undefined {
    const worth = this.worth(holding, takenAt, day);
    const convert = worth && this.converter(worth, day);
    return convert && mapAmounts(convert);
  }

  /** from 时刻的数量，经过拆股后在 to 时刻是多少。 */
  quantityAt(instrumentId: number, quantity: Decimal, from: Date, to: Date) {
    return adjustForSplits(quantity, this.splits.get(instrumentId) ?? [], from, to);
  }
}
