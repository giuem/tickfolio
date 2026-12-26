import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { instrumentKind } from "../db/schema";
import { isPastDay, parseNumber, PAST_DAY_ERROR } from "../input";
import type { JobEngine } from "../jobs/engine";
import { sourcesFor } from "../prices/sources";
import { manual } from "../providers/manual";
import type { InstrumentRef } from "../providers/types";
import { saveManualEntry } from "./manual";
import { findAccount, type SyncDeps } from "./sync";

const instrument = z.object({
  kind: z.enum(instrumentKind.enumValues),
  symbol: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  market: z.string().max(50).optional(),
  contractAddress: z.string().max(100).nullish(),
  currency: z.string().regex(/^[A-Z]{3,4}$/),
}) satisfies z.ZodType<InstrumentRef>;

/** 有行情，价格自动更新。 */
export const isListed = ({ kind, symbol, market = "", contractAddress = null }: InstrumentRef) =>
  kind === "cash" || sourcesFor({ kind, symbol, market, contractAddress }).length > 0;

export const entryRequest = z.object({
  accountId: z.number().int().positive(),
  instrument,
  day: z.string().describe("从哪天开始是这个数量，格式 YYYY-MM-DD。"),
  mode: z.enum(["quantity", "amount"]).describe("quantity 是数量，amount 是总金额。"),
  value: z.string().describe("新的总数，不是增减的部分。填 0 表示不再持有。"),
  price: z.string().optional().describe("单价，从 day 起一直沿用，直到下次修改。"),
});
type EntryRequest = z.infer<typeof entryRequest>;

/** 新资产要先取价格。等不到时先返回，价格取到后页面会自动更新。 */
const PRICE_WAIT = 8_000;

/** 记下手动账户从某天起持有多少，并等它算完。 */
export async function recordEntry(
  deps: SyncDeps & { jobs: Pick<JobEngine, "settleHistory"> },
  data: EntryRequest,
): Promise<{ error?: string }> {
  const { day, instrument: ref } = data;
  const value = parseNumber(data.value);
  if (!value) return { error: `${data.mode === "quantity" ? "数量" : "金额"}要填数字。` };
  const price = data.price === undefined ? undefined : parseNumber(data.price);
  if (data.price !== undefined && !price?.gte(0)) return { error: "单价要填不小于 0 的数字。" };
  if (!isPastDay(day)) return { error: PAST_DAY_ERROR };
  const account = await findAccount(deps, data.accountId);
  if (account.providerId !== manual.id) return { error: "只有手动录入的账户可以修改持仓。" };
  await saveManualEntry(deps, account.id, {
    instrument: ref,
    day,
    holding:
      data.mode === "quantity" ? { quantity: value } : { amount: value, currency: ref.currency },
    price,
  });
  await Promise.race([deps.jobs.settleHistory(day), sleep(PRICE_WAIT, undefined, { ref: false })]);
  return {};
}
