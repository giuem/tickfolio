import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Transaction } from "../accounts/snapshots";
import type { Database } from "../db/client";
import { accountTags, contributions, tags } from "../db/schema";
import { tagName } from "../input";
import { nextColor, TAG_COLORS } from "./tag-colors";
import { DOT, findIcon } from "../../ui/tag-icons";
import {
  arrangeTags,
  isWithin,
  lineageOf,
  TAG_NAME_MAX,
  type TagStyle,
  withoutAncestors,
} from "../../ui/tag-tree";

const fallback: TagStyle = { color: TAG_COLORS[0].value, icon: DOT };

/** 所有标签，以及各自有哪些账户。下级紧跟在上级后面。 */
export async function listTags(db: Database | Transaction) {
  const rows = arrangeTags(await db.select().from(tags).orderBy(asc(tags.id)));
  const members = await db.select().from(accountTags).orderBy(asc(accountTags.accountId));
  const accountsOf = (tagIds: readonly number[]) => [
    ...new Set(
      members.flatMap(({ tagId, accountId }) => (tagIds.includes(tagId) ? [accountId] : [])),
    ),
  ];
  const styles = new Map<string | undefined, TagStyle>();
  return rows.map((tag) => {
    // 上级排在前面，所以已经算好了。
    const above = styles.get(tag.parent) ?? fallback;
    const style = { color: tag.color ?? above.color, icon: tag.icon ?? above.icon };
    styles.set(tag.name, style);
    const tagIds = rows.filter(({ name }) => isWithin(name, tag.name)).map(({ id }) => id);
    return {
      ...tag,
      ...style,
      /** 自己设置的颜色和图标，为空表示跟随上级。 */
      own: { color: tag.color, icon: tag.icon },
      /** 直接加了这个标签的账户。 */
      accountIds: accountsOf([tag.id]),
      /** 自己和所有下级的 id。 */
      tagIds,
      /** 加了这个标签或者它的下级的账户，不重复。 */
      scope: accountsOf(tagIds),
    };
  });
}

export type Tag = Awaited<ReturnType<typeof listTags>>[number];

/** 新建还没有的标签，包括它们的上级。有上级的跟随上级的颜色和图标。 */
async function addMissing(tx: Transaction, names: readonly string[]) {
  const existing = await tx.select().from(tags);
  for (const name of names.flatMap(lineageOf)) {
    if (existing.some((tag) => tag.name === name)) continue;
    const color = lineageOf(name).length > 1 ? null : nextColor(existing.map((tag) => tag.color));
    await tx.insert(tags).values({ name, color }).onConflictDoNothing();
    existing.push({ id: 0, name, color, icon: null, description: "" });
  }
}

/** 改名后，账户原有的两个标签可能变成上下级，这时只留下级。 */
async function dropCovered(tx: Transaction) {
  const rows = await listTags(tx);
  for (const { id, name, accountIds } of rows) {
    const below = rows.filter((tag) => tag.name !== name && isWithin(tag.name, name));
    const covered = accountIds.filter((accountId) =>
      below.some((tag) => tag.accountIds.includes(accountId)),
    );
    if (covered.length === 0) continue;
    await tx
      .delete(accountTags)
      .where(and(eq(accountTags.tagId, id), inArray(accountTags.accountId, covered)));
  }
}

export const tagRequest = z.object({
  id: z.number().int().positive().optional().describe("要修改哪个标签。不填表示新建。"),
  name: tagName,
  color: z
    .union([
      z.enum(TAG_COLORS.map(({ value }) => value)),
      z
        .string()
        .toLowerCase()
        .regex(/^#[0-9a-f]{6}$/),
    ])
    .nullable()
    .describe("预设颜色的序号，或者自定义的 #rrggbb。为空表示跟随上级。"),
  icon: z
    .string()
    .refine((name) => name === DOT || findIcon(name) !== undefined, "没有这个图标")
    .nullable()
    .describe("图标的名称，例如 bitcoin，dot 是圆点。为空表示跟随上级。"),
  description: z.string().trim().max(200),
});

/** 新建或修改标签。改名时下级一起改。返回不能保存的原因。 */
export function saveTag(
  db: Database,
  { id, ...input }: z.infer<typeof tagRequest>,
): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    const { name } = input;
    const existing = await tx.select().from(tags);
    // 最上级没有可以跟随的，必须有自己的颜色。
    const isTop = lineageOf(name).length === 1;
    const color = input.color ?? (isTop ? nextColor(existing.map((tag) => tag.color)) : null);
    const values = { ...input, color };
    const current = existing.find((tag) => tag.id === id);
    if (id && !current) return "这个标签已经删除了。";
    if (current && name !== current.name && isWithin(name, current.name)) {
      return "不能把标签放到它自己下面。";
    }
    const below = existing
      .filter((tag) => current && tag.id !== id && isWithin(tag.name, current.name))
      .map((tag) => ({ id: tag.id, name: name + tag.name.slice(current!.name.length) }));
    const moving = new Set([id, ...below.map((tag) => tag.id)]);
    const taken = new Set(existing.flatMap((tag) => (moving.has(tag.id) ? [] : [tag.name])));
    if ([name, ...below.map((tag) => tag.name)].some((next) => taken.has(next))) {
      return "已经有同名的标签。";
    }
    if (below.some((tag) => tag.name.length > TAG_NAME_MAX)) {
      return `名称太长，下级标签连同上级不能超过 ${TAG_NAME_MAX} 个字。`;
    }
    await addMissing(tx, lineageOf(name).slice(0, -1));
    if (!current) {
      await tx.insert(tags).values(values);
      return undefined;
    }
    await tx.update(tags).set(values).where(eq(tags.id, current.id));
    if (name === current.name) return undefined;
    for (const tag of below) {
      await tx.update(tags).set({ name: tag.name }).where(eq(tags.id, tag.id));
    }
    await dropCovered(tx);
    return undefined;
  });
}

/** 设置账户的全部标签，还没有的标签顺便新建。选了下级时，不再单独记录它的上级。 */
export function setAccountTags(db: Database, accountId: number, names: readonly string[]) {
  return db.transaction(async (tx) => {
    await addMissing(tx, names);
    await tx.delete(accountTags).where(eq(accountTags.accountId, accountId));
    if (names.length === 0) return;
    const chosen = await tx
      .select({ tagId: tags.id })
      .from(tags)
      .where(inArray(tags.name, withoutAncestors(names)));
    await tx.insert(accountTags).values(chosen.map(({ tagId }) => ({ accountId, tagId })));
  });
}

/** 标签下还有录入的投入时不删除，否则这些记录会一起丢失。还有下级时也不删除。 */
export async function deleteTag(db: Database, id: number): Promise<string | undefined> {
  const below = (await listTags(db)).find((tag) => tag.id === id)?.tagIds.length ?? 1;
  if (below > 1) return `这个标签下还有 ${below - 1} 个标签，请先删除，或移到别处。`;
  const used = await db.$count(contributions, eq(contributions.tagId, id));
  if (used > 0) return `这个标签上有 ${used} 笔投入，请先在出入金页删除，或改到别处。`;
  await db.delete(tags).where(eq(tags.id, id));
  return undefined;
}
