import { inArray, type Column, type SQL } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import type { Database } from "../db/client";
import { listTags, type Tag } from "./tags";

/** 只看这些账户。为空表示全部。 */
export type Scope = readonly number[] | undefined;

export const inScope = (accountId: Column, scope: Scope): SQL | undefined =>
  scope && inArray(accountId, [...scope]);

export interface TagScope {
  /** 正在筛选的标签。标签不存在时不筛选。 */
  tag: Tag | undefined;
  scope: Scope;
  /** 可以选的标签。 */
  tags: Tag[];
}

/** 按标签筛选时，要看哪些账户。包括只加了下级标签的账户。 */
export async function resolveTag(
  tx: Database | Transaction,
  requested: number | undefined,
): Promise<TagScope> {
  const tags = await listTags(tx);
  const tag = tags.find(({ id }) => id === requested);
  return { tag, scope: tag?.scope, tags };
}
