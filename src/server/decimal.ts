import { Decimal as Base } from "decimal.js";
import { z } from "zod";

/** 精度够放下 18 位小数的代币乘以高价，且从不输出科学计数法，Postgres 和页面都能直接读。 */
export const Decimal = Base.clone({ precision: 60, toExpNeg: -1000, toExpPos: 1000 });
export type Decimal = Base;

/** 平台响应里的数值。parseJson 会保留数字原文，所以这里总是字符串。 */
export const decimalString = z.string().transform((text, ctx) => {
  try {
    const value = new Decimal(text);
    if (value.isFinite()) return value;
  } catch {
    // 落到下面统一报错。
  }
  ctx.addIssue({ code: "custom", message: "不是有效的数值" });
  return z.NEVER;
});
