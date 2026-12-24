/** 准备添加的一个账户。value 是它的钱包地址之类，在列表里不重复。 */
export interface AccountItem {
  value: string;
  name: string;
  /** 上次没有添加成功的原因。 */
  error?: string;
}

/** 从输入或粘贴的文字里找出符合格式的内容，不管用什么分隔。rest 是剩下认不出的部分。 */
export function parseItems(text: string, pattern: string) {
  const values: string[] = [];
  const rest = text
    .replace(new RegExp(pattern, "gi"), (match) => {
      values.push(match.toLowerCase());
      return " ";
    })
    .replace(/[\s,，;；、]+/g, " ")
    .trim();
  return { values: [...new Set(values)], rest };
}

/** 已经有同名的账户时加上编号。 */
export function defaultName(base: string, taken: readonly string[]) {
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? base : `${base} ${index}`;
    if (!taken.includes(name)) return name;
  }
}

/** 加到列表末尾，已经在列表里的跳过。 */
export function addItems(
  items: readonly AccountItem[],
  values: readonly string[],
  { baseName, names }: { baseName: string; names: readonly string[] },
) {
  const next = [...items];
  for (const value of values) {
    if (next.some((item) => item.value === value)) continue;
    const name = defaultName(baseName, [...names, ...next.map((item) => item.name)]);
    next.push({ value, name });
  }
  return next;
}

/**
 * 按添加的结果更新列表：成功的去掉，失败的留下并记录原因。results 的顺序和 adding 一致。
 * 等结果时用户可能又加了几行，或者改了名称，这些都保留。
 */
export const applyResults = (
  items: readonly AccountItem[],
  adding: readonly AccountItem[],
  results: readonly { error?: string }[],
): AccountItem[] =>
  items.flatMap((item) => {
    const index = adding.findIndex(({ value }) => value === item.value);
    if (index === -1) return [item];
    const error = results[index]?.error;
    return error === undefined ? [] : [{ ...item, error }];
  });
