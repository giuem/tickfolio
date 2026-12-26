import { z } from "zod";
import { addDays, toDay } from "../../calendar";
import { TemporaryError } from "../errors";
import type { PositionProvider } from "../types";
import { downloadReport, type FlexContext } from "./flex";
import { findEarliest, readHistory, readIncomes } from "./history";
import { readReport, type Report } from "./report";

const credentials = z.object({
  token: z.string().trim().min(1),
  queryId: z.string().trim().min(1),
  /** 接口不返回到期时间，只能由用户填写。 */
  expiresOn: z.iso.date().or(z.literal("")).optional(),
});
type Credentials = z.infer<typeof credentials>;

const REMIND_DAYS = 14;

function expiryWarnings({ expiresOn }: Credentials, now: Date) {
  if (!expiresOn || toDay(now) < addDays(expiresOn, -REMIND_DAYS)) return [];
  return [`Flex Token 在 ${expiresOn} 到期，请到 IBKR 生成新的 Token，然后重新连接。`];
}

/** 持仓和出入金在同一份报表里。IBKR 限流很严，所以同一次更新只请求一份。 */
const reports = new WeakMap<object, Promise<Report>>();

function loadReport(ctx: FlexContext) {
  let report = reports.get(ctx);
  if (!report) {
    report = downloadReport(ctx).then(readReport);
    reports.set(ctx, report);
  }
  return report;
}

const help = `在 IBKR 网页版打开 Performance & Reports > Flex Queries。

1. 在 Activity Flex Query 右侧点 +，在 Sections 里勾选以下 6 节。除第一节外，字段都点 Select All：
   - Account Information：字段只需要 Currency
   - Cash Report：选项勾选 Currency Breakout
   - Cash Transactions：选项勾选 Dividends、Payment in Lieu of Dividends、Withholding Tax、Broker Interest Paid、Broker Interest Received、Other Fees、Deposits & Withdrawals 和 Detail
   - Net Asset Value (NAV) in Base
   - Open Positions：选项勾选 Summary
   - Transfers
2. Delivery Configuration：Accounts 选择全部账户，Format 选 XML，Period 选 Last 365 Calendar Days。
3. General Configuration：Date Format 选 yyyyMMdd，Breakout by Day 选 No。
4. 保存后，点这个 Query 旁边的 i 图标查看 Query ID。
5. 回到 Flex Queries 页面，打开 Flex Web Service Configuration，启用后点 Generate New Token。Should Expire After 建议选最长的 1 年。`;

export const ibkr: PositionProvider<Credentials> = {
  id: "ibkr",
  name: "IBKR",
  auth: {
    type: "fields",
    schema: credentials,
    fields: [
      { name: "token", label: "Flex Token", secret: true },
      { name: "queryId", label: "Query ID" },
      { name: "expiresOn", label: "Token 到期日", placeholder: "例如 2027-12-31", optional: true },
    ],
  },
  help,
  // 报表每个交易日更新一次。
  schedule: { every: 24 * 60, minInterval: 10 },
  async fetchPositions(ctx) {
    const { snapshot } = await loadReport(ctx);
    const warnings = [...expiryWarnings(ctx.credentials, ctx.now), ...(snapshot.warnings ?? [])];
    return { ...snapshot, warnings };
  },
  async fetchCashFlows(ctx, { from, to }) {
    const { cashFlows, coveredSince } = await loadReport(ctx);
    if (coveredSince > from) {
      throw new TemporaryError(
        "距离上次更新已经超过 365 天，IBKR 的报表补不齐这期间的出入金，请重新添加这个账户。",
      );
    }
    return cashFlows.filter(({ occurredAt }) => occurredAt > from && occurredAt <= to);
  },
  fetchIncomes: async (ctx, range) => readIncomes(ctx, await loadReport(ctx), range),
  history: {
    note: "IBKR 要逐日取报表，补一年大约需要一小时，期间照常更新。",
    market: "US",
    earliest: findEarliest,
    fetch: readHistory,
  },
};
