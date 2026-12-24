/** 标签用名称分级，例如“加密货币/DeFi”是“加密货币”的下级。 */
const SEPARATOR = "/";

/** 包括上级在内的长度。 */
export const TAG_NAME_MAX = 50;

/** 去掉每一级前后的空格，以及空的级别。 */
export const cleanTagName = (text: string) =>
  text
    .split(SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(SEPARATOR);

/** 从最上级到自己，例如 a/b/c 得到 a、a/b、a/b/c。 */
export const lineageOf = (name: string) =>
  name.split(SEPARATOR).map((_, index, parts) => parts.slice(0, index + 1).join(SEPARATOR));

/** 是不是这个标签自己，或者它的下级。 */
export const isWithin = (name: string, ancestor: string) =>
  name === ancestor || name.startsWith(ancestor + SEPARATOR);

/** 这些标签里有没有它的下级。 */
export const isCovered = (name: string, names: readonly string[]) =>
  names.some((other) => other !== name && isWithin(other, name));

/** 去掉已经有下级的上级。选了下级就等于选了上级，不用重复记录。 */
export const withoutAncestors = (names: readonly string[]) =>
  names.filter((name) => !isCovered(name, names));

/** 标签的颜色和图标。 */
export interface TagStyle {
  color: string;
  icon: string;
}

export type Arranged<T> = T & {
  /** 上级的名称，最上级为空。 */
  parent: string | undefined;
  /** 不带上级的名称。 */
  label: string;
  /** 最上级是 0。 */
  depth: number;
};

/** 下级紧跟在上级后面，同级之间保持原来的顺序。上级不存在时，归到更上一级。 */
export function arrangeTags<T extends { name: string }>(rows: readonly T[]): Arranged<T>[] {
  const names = new Set(rows.map(({ name }) => name));
  const children = Map.groupBy(rows, ({ name }) =>
    lineageOf(name)
      .slice(0, -1)
      .findLast((ancestor) => names.has(ancestor)),
  );
  const visit = (parent: string | undefined, depth: number): Arranged<T>[] =>
    (children.get(parent) ?? []).flatMap((row) => [
      {
        ...row,
        parent,
        label: parent === undefined ? row.name : row.name.slice(parent.length + SEPARATOR.length),
        depth,
      },
      ...visit(row.name, depth + 1),
    ]);
  return visit(undefined, 0);
}
