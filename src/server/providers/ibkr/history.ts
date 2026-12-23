import { addDays, startOfDay } from "../../calendar";
import { sessionDate } from "../../prices/sessions";
import type { HistoryDay } from "../types";
import { downloadReport, type FlexContext, type ReportRange } from "./flex";
import { readReport, settledAt } from "./report";

/** 一份报表最长 365 天，包含两端。 */
const MAX_SPAN = 365;

const load = async (ctx: FlexContext, range: ReportRange) =>
  readReport(await downloadReport(ctx, range), range);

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
