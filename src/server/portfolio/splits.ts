import type { Decimal } from "../decimal";

export interface Split {
  effectiveAt: Date;
  ratio: Decimal;
}

/** 把 from 时刻的数量换算成 to 时刻的数量。 */
export function adjustForSplits(
  quantity: Decimal,
  splits: readonly Split[],
  from: Date,
  to: Date,
): Decimal {
  let adjusted = quantity;
  for (const { effectiveAt, ratio } of splits) {
    if (from < effectiveAt && effectiveAt <= to) adjusted = adjusted.times(ratio);
    if (to < effectiveAt && effectiveAt <= from) adjusted = adjusted.div(ratio);
  }
  return adjusted;
}
