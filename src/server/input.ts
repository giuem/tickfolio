import { z } from "zod";
import { toDay } from "./calendar";
import { Decimal } from "./decimal";
import { cleanTagName, TAG_NAME_MAX } from "../ui/tag-tree";

/** 拒绝操作的原因，写给用户看，例如没有这条记录。其他错误的信息可能带有 SQL 和参数，不能展示。 */
export class RefusedError extends Error {}

/** 允许带千分位逗号和空格。 */
export function parseNumber(text: string) {
  const plain = text.replace(/[,，\s]/g, "");
  return /^-?\d{1,20}(\.\d{1,18})?$/.test(plain) ? new Decimal(plain) : undefined;
}

const EARLIEST = "2000-01-01";

export const isPastDay = (day: string) =>
  z.iso.date().safeParse(day).success && day >= EARLIEST && day <= toDay(new Date());

export const PAST_DAY_ERROR = "日期不能晚于今天，也不能早于 2000 年。";

/** 包括上级，例如“加密货币/DeFi”。 */
export const tagName = z.string().transform(cleanTagName).pipe(z.string().min(1).max(TAG_NAME_MAX));
