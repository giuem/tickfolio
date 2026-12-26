import { setTimeout as sleep } from "node:timers/promises";
import { createServerFn } from "@tanstack/solid-start";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { toDay } from "../calendar";
import { getDb } from "../db/client";
import { accounts, cashFlowCategory, contributions } from "../db/schema";
import { currentDisplay } from "../display";
import { isPastDay, parseNumber, PAST_DAY_ERROR, tagName } from "../input";
import { getJobs } from "../jobs/engine";
import { getProvider } from "../providers/registry";
import { correctCashFlow, getCashFlows } from "./cash-flows";
import { CONTRIBUTION_CURRENCIES } from "./currencies";
import { loadStarts } from "./invested";
import { present } from "./present";
import { readConsistently } from "./read";
import { TAG_COLORS } from "./tag-colors";
import { deleteTag, listTags, saveTag } from "./tags";
import { filterInput } from "../../ui/account-filter";
import { DOT, findIcon } from "../../ui/tag-icons";

const id = z.number().int().positive();
/** 预设颜色的序号，或者自定义的 #rrggbb。 */
const color = z.union([
  z.enum(TAG_COLORS.map(({ value }) => value)),
  z
    .string()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/),
]);
type Outcome = { error?: string };

const icon = z.string().refine((name) => name === DOT || findIcon(name) !== undefined);

export const submitTag = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: id.optional(),
      name: tagName,
      color: color.nullable(),
      icon: icon.nullable(),
      description: z.string().trim().max(200),
    }),
  )
  .handler(async ({ data }): Promise<Outcome> => ({ error: await saveTag(getDb(), data) }));

export const removeTag = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }): Promise<Outcome> => ({ error: await deleteTag(getDb(), data.id) }));

const earliest = (items: { since: string | undefined }[]) =>
  items.flatMap(({ since }) => since ?? []).toSorted()[0];

/** 投入可以算在哪些标签和账户上。since 是开始自动识别充值和提现的日期，手动录入的和不记录出入金的账户没有。 */
async function loadTargets() {
  const db = getDb();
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
    const isRecorded = recordCashFlows && getProvider(providerId).auth.type !== "none";
    return { ...account, since: isRecorded ? starts.get(account.id) : undefined };
  });
  const tags = (await listTags(db)).map(({ id, name, scope }) => ({
    id,
    name,
    since: earliest(listed.filter(({ id }) => scope.includes(id))),
  }));
  return { tags, accounts: listed, since: earliest(listed) };
}

const FLOWS_PER_PAGE = 10;

export const loadCashFlows = createServerFn({ method: "GET" })
  .validator(z.object({ page: id, ...filterInput }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const result = await readConsistently(getDb(), (tx) =>
      getCashFlows(tx, { currency: settings.currency, pageSize: FLOWS_PER_PAGE, ...data }),
    );
    // 录入时填的金额是原文，不会按比例缩放，所以隐藏金额时不给出。
    const flows = settings.hidden
      ? result.flows.map((flow) => ({ ...flow, entry: undefined }))
      : result.flows;
    return {
      settings,
      today: toDay(new Date()),
      targets: await loadTargets(),
      result: present({ ...result, flows }, settings),
    };
  });

export type CashFlowPage = Awaited<ReturnType<typeof loadCashFlows>>;
export type Flow = CashFlowPage["result"]["flows"][number];
export type Targets = CashFlowPage["targets"];

export const correctFlow = createServerFn({ method: "POST" })
  .validator(
    z.object({
      target: z.union([
        z.object({ id }).strict(),
        z.object({ accountId: id, date: z.iso.date() }).strict(),
      ]),
      category: z.enum(cashFlowCategory.enumValues),
    }),
  )
  .handler(({ data: { target, category } }) =>
    correctCashFlow({ db: getDb(), findProvider: getProvider }, target, category),
  );

/** 等以前的汇率取到再返回。等不到时先返回，之后刷新页面会按正确的汇率显示。 */
const RATE_WAIT = 8_000;

export const saveContribution = createServerFn({ method: "POST" })
  .validator(
    z.object({
      /** 为空表示新录入一笔。 */
      id: id.optional(),
      date: z.string(),
      direction: z.enum(["in", "out"]),
      amount: z.string(),
      currency: z.enum(CONTRIBUTION_CURRENCIES),
      target: z.union([
        z.object({ tagId: id, accountId: z.null() }),
        z.object({ tagId: z.null(), accountId: id }),
        // 不指定，只计入总数。
        z.object({ tagId: z.null(), accountId: z.null() }),
      ]),
      coversPast: z.boolean(),
      note: z.string().trim().max(100),
    }),
  )
  .handler(async ({ data }): Promise<Outcome> => {
    const { date, currency, target, coversPast, note } = data;
    const amount = parseNumber(data.amount);
    if (!amount?.gt(0)) return { error: "金额要大于 0。" };
    if (!isPastDay(date)) return { error: PAST_DAY_ERROR };
    const signed = data.direction === "out" ? amount.negated() : amount;
    const row = { date, currency, coversPast, note, amount: signed.toFixed(), ...target };
    const db = getDb();
    const saved = data.id
      ? await db.update(contributions).set(row).where(eq(contributions.id, data.id)).returning()
      : await db.insert(contributions).values(row).returning();
    if (saved.length === 0) return { error: "这笔记录已经删除了。" };
    const rates = getJobs()
      .coverRates(date)
      .catch((error: unknown) => console.error("更新以前的汇率失败", error));
    await Promise.race([rates, sleep(RATE_WAIT, undefined, { ref: false })]);
    return {};
  });

export const deleteContribution = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }) => {
    await getDb().delete(contributions).where(eq(contributions.id, data.id));
  });
