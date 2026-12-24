import { z } from "zod";
import { toDay } from "./calendar";
import { Decimal } from "./decimal";

/** 允许带千分位逗号和空格。 */
export function parseNumber(text: string) {
  const plain = text.replace(/[,，\s]/g, "");
  return /^-?\d{1,20}(\.\d{1,18})?$/.test(plain) ? new Decimal(plain) : undefined;
}

const EARLIEST = "2000-01-01";

export const isPastDay = (day: string) =>
  z.iso.date().safeParse(day).success && day >= EARLIEST && day <= toDay(new Date());

export const PAST_DAY_ERROR = "日期不能晚于今天，也不能早于 2000 年。";

export const tagName = z.string().trim().min(1).max(20);
