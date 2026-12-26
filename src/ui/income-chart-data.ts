import { Decimal } from "decimal.js";

export interface IncomeMonth {
  /** 例如 "2026-12"。 */
  month: string;
  /** 扣税后的分红。 */
  dividend: string;
  /** 收到的利息减去付出的，融资时是负数。 */
  interest: string;
}

/** 每个月占的宽度里，柱子一共占多少。 */
const FILL = 0.7;
const MAX_BAR = 18;
const PADDING = 0.08;

/** 每个月两根柱子，左边是分红，右边是利息。一直没有利息时只画分红。x 是第几个月，slot 是每个月占多少像素。 */
export function layoutIncomeChart(months: readonly IncomeMonth[], slot: number) {
  const hasInterest = months.some(({ interest }) => Number(interest) !== 0);
  const width = Math.min(FILL / (hasInterest ? 2 : 1), MAX_BAR / slot);
  const barsOf = (field: "dividend" | "interest", offset: number) =>
    months.flatMap((item, index) => {
      const amount = Number(item[field]);
      const from = index + offset;
      return amount === 0 ? [] : [{ key: item.month, from, to: from + width, amount }];
    });
  const amounts = months.flatMap(({ dividend, interest }) => [dividend, interest]);
  const low = Decimal.min(0, ...amounts);
  const high = Decimal.max(0, ...amounts);
  const spread = high.minus(low);
  const padding = spread.isZero() ? new Decimal(1) : spread.times(PADDING);
  // 都是正数时 0 就是底边，不用留空白。
  const bottom = low.isZero() ? low : low.minus(padding);
  const top = high.plus(padding);
  return {
    dividends: barsOf("dividend", hasInterest ? -width : -width / 2),
    interests: hasInterest ? barsOf("interest", 0) : [],
    bottom: bottom.toNumber(),
    top: top.toNumber(),
    span: top.minus(bottom),
    ticks: [low, high].filter((tick) => !tick.isZero()),
  };
}
