import { addDays, startOfDay, toDay } from "../../calendar";
import { sessionDate } from "../../prices/sessions";
import type { DateRange, HistoryDay, ProviderIncome } from "../types";
import { downloadReport, NoReportError, type FlexContext, type ReportRange } from "./flex";
import { readReport, type Report, settledAt } from "./report";

/** 一份报表最长 365 天，包含两端。 */
const MAX_SPAN = 365;

const load = async (ctx: FlexContext, range: ReportRange) =>
  readReport(await downloadReport(ctx, range), range);

/** 一段一段往前取，直到没有更早的净值。每段大约要 15 秒。 */
export async function findEarliest(ctx: FlexContext, before: Date) {
  let earliest: string | undefined;
  for (let newer = sessionDate("US", before); ; newer = earliest) {
    const from = addDays(newer, 1 - MAX_SPAN);
    let first: string | undefined;
    try {
      first = (await load(ctx, { from, to: newer })).days[0];
    } catch (error) {
      // 第一段就没有报表时，说明有别的问题。
      if (!earliest || !(error instanceof NoReportError)) throw error;
    }
    if (!first || first >= newer) break;
    earliest = first;
  }
  return earliest && toDay(settledAt(earliest));
}

/** 日常更新的报表只有最近 365 天，更早的分红和利息一段一段往前取。每段大约要 15 秒。 */
export async function readIncomes(ctx: FlexContext, latest: Report, { from, to }: DateRange) {
  const found: ProviderIncome[] = [];
  let newer: string | undefined;
  for (let report = latest; ;) {
    if (!report.incomes) return undefined;
    found.push(...report.incomes);
    // 报表要以有净值的日子结尾，所以和前一段重叠一天，重复的由流水号去掉。
    const [first] = report.days;
    if (report.coveredSince <= from || !first || first === newer) break;
    newer = first;
    try {
      report = await load(ctx, { from: addDays(first, 1 - MAX_SPAN), to: first });
    } catch (error) {
      if (error instanceof NoReportError) break;
      throw error;
    }
  }
  return found.filter(({ occurredAt }) => occurredAt > from && occurredAt <= to);
}

/**
 * 从新到旧，逐日取回历史持仓。
 * 整段的报表只有最后一天的持仓，所以先用它得到有净值的日期和全部出入金，再每天取一份。
 */
export async function* readHistory(
  ctx: FlexContext,
  { since, before }: { since: string; before: Date },
): AsyncGenerator<HistoryDay> {
  const oldest = sessionDate("US", startOfDay(since));
  let newer = sessionDate("US", before);
  while (newer > oldest) {
    const start = addDays(newer, 1 - MAX_SPAN);
    // 包含 newer 那天，因为那天的出入金发生在它的前一份快照之后。
    const span = await load(ctx, { from: start > oldest ? start : oldest, to: newer });
    const days = span.days.filter((day) => day >= oldest && day < newer).toReversed();
    if (days.length === 0) return;
    for (const day of days) {
      const { snapshot } = await load(ctx, { from: day, to: day });
      const [takenAt, end] = [settledAt(day), settledAt(newer)];
      yield {
        takenAt,
        positions: snapshot.positions,
        cashFlows: span.cashFlows.filter(
          ({ occurredAt }) => occurredAt > takenAt && occurredAt <= end,
        ),
      };
      newer = day;
    }
  }
}
