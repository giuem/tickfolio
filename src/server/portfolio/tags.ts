import { asc, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client";
import { accountTags, contributions, tags } from "../db/schema";
import { nextColor } from "./tag-colors";

/** 所有标签，以及各自有哪些账户。 */
export async function listTags(db: Database) {
  const rows = await db.select().from(tags).orderBy(asc(tags.id));
  const members = await db.select().from(accountTags).orderBy(asc(accountTags.accountId));
  return rows.map((tag) => ({
    ...tag,
    accountIds: members.flatMap(({ tagId, accountId }) => (tagId === tag.id ? [accountId] : [])),
  }));
}

export type Tag = Awaited<ReturnType<typeof listTags>>[number];

/** 新建或修改标签。返回不能保存的原因。 */
export function saveTag(
  db: Database,
  { id, ...values }: { id?: number; name: string; color: number; description: string },
): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    const [same] = await tx.select().from(tags).where(eq(tags.name, values.name));
    if (same && same.id !== id) return "已经有同名的标签。";
    const saved = id
      ? await tx.update(tags).set(values).where(eq(tags.id, id)).returning()
      : await tx.insert(tags).values(values).returning();
    return saved.length > 0 ? undefined : "这个标签已经删除了。";
  });
}

/** 设置账户的全部标签，还没有的标签顺便新建。 */
export function setAccountTags(db: Database, accountId: number, names: readonly string[]) {
  return db.transaction(async (tx) => {
    const existing = await tx.select().from(tags);
    const known = new Set(existing.map(({ name }) => name));
    for (const name of new Set(names)) {
      if (known.has(name)) continue;
      const color = nextColor(existing);
      await tx.insert(tags).values({ name, color }).onConflictDoNothing();
      existing.push({ id: 0, name, color, description: "" });
    }
    await tx.delete(accountTags).where(eq(accountTags.accountId, accountId));
    if (names.length === 0) return;
    const chosen = await tx
      .select({ tagId: tags.id })
      .from(tags)
      .where(inArray(tags.name, [...names]));
    await tx.insert(accountTags).values(chosen.map(({ tagId }) => ({ accountId, tagId })));
  });
}

/** 标签下还有录入的投入时不删除，否则这些记录会一起丢失。 */
export async function deleteTag(db: Database, id: number): Promise<string | undefined> {
  const used = await db.$count(contributions, eq(contributions.tagId, id));
  if (used > 0) return `这个标签上有 ${used} 笔投入，请先在出入金页删除，或改到别处。`;
  await db.delete(tags).where(eq(tags.id, id));
  return undefined;
}
