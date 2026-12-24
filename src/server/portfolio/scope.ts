import { asc, eq, inArray, type Column, type SQL } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import type { Database } from "../db/client";
import { accountTags, tags } from "../db/schema";

/** 只看这些账户。为空表示全部。 */
export type Scope = readonly number[] | undefined;

export const inScope = (accountId: Column, scope: Scope): SQL | undefined =>
  scope && inArray(accountId, [...scope]);

export interface TagScope {
  /** 正在筛选的标签。标签不存在时不筛选。 */
  tagId: number | undefined;
  scope: Scope;
  /** 可以选的标签。 */
  tags: { id: number; name: string }[];
}

/** 按标签筛选时，要看哪些账户。 */
export async function resolveTag(
  tx: Database | Transaction,
  requested: number | undefined,
): Promise<TagScope> {
  const rows = await tx.select().from(tags).orderBy(asc(tags.id));
  const tagId = rows.find((tag) => tag.id === requested)?.id;
  if (tagId === undefined) return { tagId, scope: undefined, tags: rows };
  const members = await tx
    .select({ id: accountTags.accountId })
    .from(accountTags)
    .where(eq(accountTags.tagId, tagId));
  return { tagId, scope: members.map(({ id }) => id), tags: rows };
}
