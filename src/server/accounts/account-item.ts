import type { Field, PositionProvider } from "../providers/types";

/** 每个账户各填一个的那一项，例如钱包地址。 */
export const itemOf = ({ auth }: PositionProvider) =>
  auth.type === "fields" ? auth.fields.find((field) => field.itemPattern) : undefined;

export const itemsIn = (credentials: unknown, { name, itemPattern }: Field): string[] =>
  String((credentials as Record<string, unknown>)[name]).match(new RegExp(itemPattern!, "gi")) ??
  [];

/** 太长的只留头尾，例如 0x42b9…d990。 */
export const shortId = (id: string) => (id.length > 16 ? `${id.slice(0, 6)}…${id.slice(-4)}` : id);
