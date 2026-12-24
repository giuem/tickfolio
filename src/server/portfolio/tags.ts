import { asc, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { accountTags, contributions, tags } from "../db/schema";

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
  { id, name, accountIds }: { id?: number; name: string; accountIds: readonly number[] },
): Promise<string | undefined> {
  return db.transaction(async (tx) => {
    const [same] = await tx.select().from(tags).where(eq(tags.name, name));
    if (same && same.id !== id) return "已经有同名的标签。";
    const [saved] = id
      ? await tx.update(tags).set({ name }).where(eq(tags.id, id)).returning()
      : await tx.insert(tags).values({ name }).returning();
    if (!saved) return "这个标签已经删除了。";
    await tx.delete(accountTags).where(eq(accountTags.tagId, saved.id));
    if (accountIds.length > 0) {
      await tx
        .insert(accountTags)
        .values(accountIds.map((accountId) => ({ accountId, tagId: saved.id })));
    }
    return undefined;
  });
}

/** 标签下还有录入的投入时不删除，否则这些记录会一起丢失。 */
export async function deleteTag(db: Database, id: number): Promise<string | undefined> {
  const used = await db.$count(contributions, eq(contributions.tagId, id));
  if (used > 0) return `这个标签上有 ${used} 笔投入，请先在出入金页删除，或改到别处。`;
  await db.delete(tags).where(eq(tags.id, id));
  return undefined;
}
