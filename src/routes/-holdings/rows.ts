import { Decimal } from "decimal.js";
import type { Sorting } from "~/ui/table";

export const SORT_KEYS = ["value", "day", "unrealized", "gain"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

interface Sortable {
  value: string;
  /** 今天新买入的没有涨跌幅。 */
  dayRate: string | null;
  /** 平台没有给出成本时为空。 */
  unrealized: { gain: string } | null;
  gain: string;
}

const pick: Record<SortKey, (row: Sortable) => string | null> = {
  value: (row) => row.value,
  // 这一列显示的是涨跌幅，所以按涨跌幅排。
  day: (row) => row.dayRate,
  unrealized: (row) => row.unrealized?.gain ?? null,
  gain: (row) => row.gain,
};

/** 按某一列排序。没有数值的不论什么方向都排在最后。 */
export function sortRows<T extends Sortable>(
  rows: readonly T[],
  { by, ascending }: Sorting & { by: SortKey },
) {
  const valueOf = pick[by];
  return rows.toSorted((a, b) => {
    const [left, right] = [valueOf(a), valueOf(b)];
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return new Decimal(left).cmp(right) * (ascending ? 1 : -1);
  });
}

interface Searchable {
  name: string;
  symbol: string | null;
  accountName: string;
  legs: readonly { symbol: string }[];
}

/** 名称、代码、账户，以及 DeFi 仓位里的代币，不分大小写。几个词之间用空格隔开时，都要符合。 */
export function matchesSearch(
  { name, symbol, accountName, legs }: Searchable,
  query: string,
): boolean {
  const text = [name, symbol, accountName, ...legs.map((leg) => leg.symbol)]
    .join(" ")
    .toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}
