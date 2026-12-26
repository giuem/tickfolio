import { asc, inArray, type Column, type SQL } from "drizzle-orm";
import { type FilterSearch, resolveSelection } from "../../ui/account-filter";
import type { Transaction } from "../accounts/snapshots";
import type { Database } from "../db/client";
import { accounts } from "../db/schema";
import { listTags } from "./tags";

/** 只看这些账户。为空表示全部。 */
export type Scope = readonly number[] | undefined;

export const inScope = (accountId: Column, scope: Scope): SQL | undefined =>
  scope && inArray(accountId, [...scope]);

/** 按标签和账户筛选时，要看哪些账户，以及页面上有哪些可以选。 */
export async function resolveFilter(tx: Database | Transaction, requested: FilterSearch) {
  const options = {
    tags: await listTags(tx),
    accounts: await tx
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .orderBy(asc(accounts.createdAt), asc(accounts.id)),
  };
  const selection = resolveSelection(requested, options);
  return {
    selection,
    scope: selection.scope,
    filter: { ...options, isActive: selection.scope !== undefined },
  };
}

type Resolved = Awaited<ReturnType<typeof resolveFilter>>;
export type Selection = Resolved["selection"];
export type FilterOptions = Pick<Resolved["filter"], "tags" | "accounts">;
