import { z } from "zod";
import { isWithin } from "./tag-tree";

/** 网址里的一个或几个 id，例如 3 或者 "1,2"。为空表示没有选。 */
const idList = z.union([z.number().int().positive(), z.string().regex(/^\d+(,\d+)*$/)]).optional();
type IdList = z.infer<typeof idList>;

/** 按标签和账户筛选整个页面，可以混着选几个。都为空表示全部。 */
export interface FilterSearch {
  tag?: IdList;
  account?: IdList;
}

/** 服务端函数的参数。 */
export const filterInput = { tag: idList, account: idList };

/** 页面网址里的参数，格式不对时不筛选。 */
export const filterSearch = { tag: idList.catch(undefined), account: idList.catch(undefined) };

/** 换页面时继续按同样的标签和账户筛选。 */
export const keepFilter = ({ tag, account }: FilterSearch): FilterSearch => ({
  ...(tag && { tag }),
  ...(account && { account }),
});

const parseIds = (list: IdList) => (list === undefined ? [] : String(list).split(",").map(Number));

const formatIds = (items: readonly { id: number }[]): IdList =>
  items.length > 1 ? items.map(({ id }) => id).join(",") : items[0]?.id;

interface TagOption {
  id: number;
  name: string;
  /** 加了这个标签或者它的下级的账户。 */
  scope: readonly number[];
}

interface Options<T, A> {
  tags: readonly T[];
  accounts: readonly A[];
}

/** 选中的标签和账户合起来的范围。已经删除的，以及被选中的标签包含的，都去掉。 */
export function resolveSelection<T extends TagOption, A extends { id: number }>(
  search: FilterSearch,
  options: Options<T, A>,
) {
  const tagIds = parseIds(search.tag);
  const accountIds = parseIds(search.account);
  const asked = options.tags.filter(({ id }) => tagIds.includes(id));
  const tags = asked.filter(
    (tag) => !asked.some((other) => other.id !== tag.id && isWithin(tag.name, other.name)),
  );
  const covered = new Set(tags.flatMap(({ scope }) => scope));
  const accounts = options.accounts.filter(({ id }) => accountIds.includes(id) && !covered.has(id));
  return {
    tags,
    /** 单独选的账户。 */
    accounts,
    /** 一共要看哪些账户，不重复。为空表示全部。 */
    scope:
      tags.length + accounts.length > 0 ? [...covered, ...accounts.map(({ id }) => id)] : undefined,
  };
}

/** 选中一个标签或账户，已经选中时取消。其他选中的不变。 */
export function toggleFilter(
  search: FilterSearch,
  options: Options<TagOption, { id: number }>,
  kind: keyof FilterSearch,
  id: number,
): { tag: IdList; account: IdList } {
  const { tags, accounts } = resolveSelection(search, options);
  const ids = { tag: tags.map((tag) => tag.id), account: accounts.map((account) => account.id) };
  const next = ids[kind].includes(id)
    ? ids[kind].filter((other) => other !== id)
    : [...ids[kind], id];
  const changed = resolveSelection(
    {
      tag: ids.tag.join() || undefined,
      account: ids.account.join() || undefined,
      [kind]: next.join() || undefined,
    },
    options,
  );
  return { tag: formatIds(changed.tags), account: formatIds(changed.accounts) };
}

/**
 * 最上级的标签各占一格。选中的是下级时，在它的上级那一格写出完整名称。
 * 没有选中时 selected 是 false。
 */
export function filterChips<T extends TagOption & { label: string; parent: string | undefined }>(
  tags: readonly T[],
  chosen: readonly T[],
) {
  return tags
    .filter(({ parent }) => parent === undefined)
    .map((tag) => {
      const inside = chosen.filter(({ name }) => isWithin(name, tag.name));
      const first = inside[0];
      if (!first || first.id === tag.id) return { tag, text: tag.label, selected: !!first };
      const more = inside.length > 1 ? ` 等 ${inside.length} 个` : "";
      return { tag, text: first.name.replaceAll("/", " / ") + more, selected: true };
    });
}
