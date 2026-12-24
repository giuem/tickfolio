import type { Decimal } from "../decimal";
import type { instruments } from "../db/schema";

export type Instrument = Pick<
  typeof instruments.$inferSelect,
  "kind" | "symbol" | "market" | "contractAddress"
>;

export interface PricePoint {
  /** 价格归属的日期，按北京时间收盘的那天算。 */
  day: string;
  price: Decimal;
  asOf: Date;
}

export interface PriceHistory {
  currency: string;
  /** 已经收盘的日价，都是没有按拆股调整过的原始价。 */
  closes: PricePoint[];
  /** 最新价。收盘后就是最后一个收盘价。 */
  latest?: PricePoint;
  /** 已经收盘、但这个源没有给出可信收盘价的日期，要用别的源补上。 */
  missing?: string[];
  splits?: { effectiveAt: Date; ratio: Decimal }[];
}

export interface SourceContext {
  fetch: typeof fetch;
  signal?: AbortSignal;
  now: Date;
}

export interface PriceSource {
  id: string;
  supports(instrument: Instrument): boolean;
  /** 返回 from 当天到现在的价格。取不到时抛错，由下一个源接替。 */
  load(ctx: SourceContext, instrument: Instrument, from: string): Promise<PriceHistory>;
}
