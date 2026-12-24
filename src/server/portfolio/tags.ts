import { and, asc, eq, inArray } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import type { Database } from "../db/client";
import { accountTags, contributions, tags } from "../db/schema";
import { nextColor } from "./tag-colors";
import {
  arrangeTags,
  isWithin,
  lineageOf,
  TAG_NAME_MAX,
  withoutAncestors,
} from "../../ui/tag-tree";

/** 所有标签，以及各自有哪些账户。下级紧跟在上级后面。 */
export async function listTags(db: Database | Transaction) {
  const rows = arrangeTags(await db.select().from(tags).orderBy(asc(tags.id)));
  const members = await db.select().from(accountTags).orderBy(asc(accountTags.accountId));
  const accountsOf = (tagIds: readonly number[]) => [
    ...new Set(
      members.flatMap(({ tagId, accountId }) => (tagIds.includes(tagId) ? [accountId] : [])),
    ),
  ];
  return rows.map((tag) => {
    const tagIds = rows.filter(({ name }) => isWithin(name, tag.name)).map(({ id }) => id);
    return {
      ...tag,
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

/** 新建还没有的标签，包括它们的上级。 */
async function addMissing(tx: Transaction, names: readonly string[]) {
  const existing = await tx.select().from(tags);
  for (const name of names.flatMap(lineageOf)) {
    if (existing.some((tag) => tag.name === name)) continue;
    const color = nextColor(existing);
    await tx.insert(tags).values({ name, color }).onConflictDoNothing();
    existing.push({ id: 0, name, color, description: "" });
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

/** 新建或修改标签。改名时下级一起改。返回不能保存的原因。 */
export function saveTag(
  db: Database,
  { id, ...values }: { id?: number; name: string; color: string; description: string },
): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    const { name } = values;
    const existing = await tx.select().from(tags);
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
