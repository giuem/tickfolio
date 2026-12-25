import { Decimal as Base } from "decimal.js";
import { z } from "zod";

/** 精度够放下 18 位小数的代币乘以高价，且从不输出科学计数法，Postgres 和页面都能直接读。 */
export const Decimal = Base.clone({ precision: 60, toExpNeg: -1000, toExpPos: 1000 });
export type Decimal = Base;

/** 收益率和占比最多保留 8 位小数，30 位有效数字足够，算除法比 Decimal 快得多。不要用来算金额。 */
export const Ratio = Base.clone({ precision: 30, toExpNeg: -1000, toExpPos: 1000 });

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
