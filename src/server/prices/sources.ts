import { binance, bitget, gate, okx } from "./crypto";
import { danjuan, eastmoneyFund } from "./funds";
import { eastmoney, yahoo } from "./stocks";
import type { Instrument, PriceSource } from "./types";

/** 同类资产按先后顺序尝试，前面的失败了才用后面的。 */
const sources: PriceSource[] = [
  yahoo,
  eastmoney,
  danjuan,
  eastmoneyFund,
  binance,
  okx,
  gate,
  bitget,
];

export const sourcesFor = (instrument: Instrument) =>
  sources.filter((source) => source.supports(instrument));

/** 依次尝试，返回第一个成功的结果。全部失败时抛出包含每个源的错误。 */
export async function firstSuccess<S extends { id: string }, T>(
  candidates: S[],
  load: (source: S) => Promise<T>,
): Promise<{ source: string; result: T }> {
  const errors: unknown[] = [];
  for (const source of candidates) {
    try {
      return { source: source.id, result: await load(source) };
    } catch (error) {
      errors.push(error);
    }
  }
  throw new AggregateError(errors, `${candidates.map(({ id }) => id).join("、")} 都没有取到数据`);
}
