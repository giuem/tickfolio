import { setTimeout as sleep } from "node:timers/promises";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db/client";
import { accounts, contributions } from "../db/schema";
import { isPastDay, parseNumber, PAST_DAY_ERROR } from "../input";
import type { JobEngine } from "../jobs/engine";
import type { PositionProvider } from "../providers/types";
import { CONTRIBUTION_CURRENCIES } from "./currencies";
import { loadStarts } from "./invested";
import { listTags } from "./tags";

const id = z.number().int().positive();

const earliest = (items: { since: string | undefined }[]) =>
  items.flatMap(({ since }) => since ?? []).toSorted()[0];

/** 投入可以算在哪些标签和账户上。since 是开始自动识别充值和提现的日期，手动录入的和不记录出入金的账户没有。 */
export async function loadTargets(db: Database, findProvider: (id: string) => PositionProvider) {
  const starts = await db.transaction(loadStarts);
  const rows = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      providerId: accounts.providerId,
      recordCashFlows: accounts.recordCashFlows,
    })
    .from(accounts)
    .orderBy(asc(accounts.createdAt), asc(accounts.id));
  const listed = rows.map(({ providerId, recordCashFlows, ...account }) => {
    const isRecorded = recordCashFlows && findProvider(providerId).auth.type !== "none";
    return { ...account, since: isRecorded ? starts.get(account.id) : undefined };
  });
  const tags = (await listTags(db)).map(({ id, name, scope }) => ({
    id,
    name,
    since: earliest(listed.filter(({ id }) => scope.includes(id))),
  }));
  return { tags, accounts: listed, since: earliest(listed) };
}

export const contributionRequest = z.object({
  id: id.optional().describe("要修改哪一笔。不填表示新录入一笔。"),
  date: z.string().describe("格式 YYYY-MM-DD。按这一天的汇率换算成其他货币。"),
  direction: z.enum(["in", "out"]).describe("in 是投入，out 是取出。"),
  amount: z.string().describe("大于 0 的数字。"),
  currency: z.enum(CONTRIBUTION_CURRENCIES),
  target: z
    .union([
      z.object({ tagId: id, accountId: z.null() }),
      z.object({ tagId: z.null(), accountId: id }),
      z.object({ tagId: z.null(), accountId: z.null() }),
    ])
    .describe("算在哪个标签或账户上。都为空时算在全部账户上，只计入总数。"),
  coversPast: z
    .boolean()
    .describe("true 是接入以前投的钱，false 是接入以后投的、没有自动识别到的钱。"),
  note: z.string().trim().max(100),
});

/** 等以前的汇率取到再返回。等不到时先返回，之后刷新页面会按正确的汇率显示。 */
const RATE_WAIT = 8_000;

/** 录入一笔投入，或者修改以前录入的。 */
export async function recordContribution(
  { db, jobs }: { db: Database; jobs: Pick<JobEngine, "coverRates"> },
  data: z.infer<typeof contributionRequest>,
): Promise<{ id: number } | { error: string }> {
  const { date, currency, target, coversPast, note } = data;
  const amount = parseNumber(data.amount);
  if (!amount?.gt(0)) return { error: "金额要大于 0。" };
  if (!isPastDay(date)) return { error: PAST_DAY_ERROR };
  const signed = data.direction === "out" ? amount.negated() : amount;
  const row = { date, currency, coversPast, note, amount: signed.toFixed(), ...target };
  const [saved] = data.id
    ? await db.update(contributions).set(row).where(eq(contributions.id, data.id)).returning()
    : await db.insert(contributions).values(row).returning();
  if (!saved) return { error: "这笔记录已经删除了。" };
  const rates = jobs
    .coverRates(date)
    .catch((error: unknown) => console.error("更新以前的汇率失败", error));
  await Promise.race([rates, sleep(RATE_WAIT, undefined, { ref: false })]);
  return { id: saved.id };
}

/** 返回删除的那一笔。已经没有了时为空。 */
export async function removeContribution(db: Database, id: number) {
  const [removed] = await db.delete(contributions).where(eq(contributions.id, id)).returning();
  return removed;
}
