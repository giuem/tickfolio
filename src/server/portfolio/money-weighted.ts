import { Decimal } from "../decimal";

/** 时间太短时，年化会把几天的涨跌放大成没有意义的数字。 */
const MIN_ANNUAL_DAYS = 90;
const YEAR = 365;
const DAY = 86_400_000;
/** 年化的范围，超出时不显示。 */
const LOWEST = -0.9999;
const HIGHEST = 100;

interface Point {
  date: string;
  value: string;
  /** 期初资产加上之后的净投入。 */
  principal: string;
}

/**
 * 按实际投入的钱算的收益率，和 TWR 不同，钱多的时候涨跌影响更大。points 的第一个是期初。
 * 出入金按当天结束时发生处理，和 TWR 一致。
 */
export function moneyWeighted(points: readonly Point[]) {
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last) return { rate: null, annualRate: null };
  const dayOf = ({ date }: Point) => (Date.parse(date) - Date.parse(first.date)) / DAY;
  const days = dayOf(last);
  return { rate: simpleRate(points, dayOf, days), annualRate: annualize(points, dayOf, days) };
}

/** 收益除以平均投入的本金，本金按投入了多少天加权。 */
function simpleRate(points: readonly Point[], dayOf: (point: Point) => number, days: number) {
  if (days === 0) return null;
  const last = points.at(-1)!;
  const weighted = points.slice(0, -1).map((point, index) => {
    const held = dayOf(points[index + 1]!) - dayOf(point);
    return new Decimal(point.principal).times(held);
  });
  const average = Decimal.sum(0, ...weighted).div(days);
  // 取出的比投入的多时没有意义。
  if (!average.gt(0)) return null;
  const gain = new Decimal(last.value).minus(last.principal);
  return gain.div(average).toDecimalPlaces(8).toString();
}

/** 每笔投入都按同样的年利率增长到最后一天，正好等于现在的资产，这个利率就是年化（XIRR）。 */
function annualize(points: readonly Point[], dayOf: (point: Point) => number, days: number) {
  if (days < MIN_ANNUAL_DAYS) return null;
  const flows = points.flatMap((point, index) => {
    const amount = new Decimal(point.principal).minus(points[index - 1]?.principal ?? 0).toNumber();
    return amount === 0 ? [] : [{ amount, years: (days - dayOf(point)) / YEAR }];
  });
  const closing = Number(points.at(-1)!.value);
  const surplus = (rate: number) =>
    flows.reduce((sum, { amount, years }) => sum + amount * (1 + rate) ** years, 0) - closing;
  let [low, high] = [LOWEST, HIGHEST];
  if (!(surplus(low) < 0 && surplus(high) > 0)) return null;
  for (let step = 0; step < 60; step += 1) {
    const middle = (low + high) / 2;
    if (surplus(middle) > 0) high = middle;
    else low = middle;
  }
  return new Decimal(low).toDecimalPlaces(6).toString();
}
