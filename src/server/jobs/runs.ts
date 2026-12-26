import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, max, min, sql } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import type { Database } from "../db/client";
import { accounts, jobRuns } from "../db/schema";
import { toProviderError } from "../providers/errors";

export type JobKind = typeof jobRuns.$inferSelect.kind;

export interface RunResult {
  /** 成功了多少。 */
  done: number;
  /** 没有成功的，以及可以给用户看的原因。 */
  problems: { subject?: string; message: string }[];
}

/** 运行记录保留多久。 */
const RETENTION = 14 * 24 * 3_600_000;

/** 可以给用户看的原因。依次试过几个源时，把每个源的都列出来。 */
export function describeError(error: unknown) {
  const causes: unknown[] = error instanceof AggregateError ? error.errors : [error];
  return [...new Set(causes.map((cause) => toProviderError(cause).message))].join("");
}

/** 每种原因影响了哪些。 */
export function groupProblems(problems: RunResult["problems"]) {
  const subjects = new Map<string, string[]>();
  for (const { subject, message } of problems) {
    subjects.set(message, [...(subjects.get(message) ?? []), ...(subject ? [subject] : [])]);
  }
  return [...subjects].map(([message, names]) => ({ message, names }));
}

/** 例如“AAPL、TSLA：连不上 example.com。”，每种原因一行。 */
function summarize(problems: RunResult["problems"]) {
  const lines = groupProblems(problems).map(({ message, names }) =>
    names.length > 0 ? `${names.join("、")}：${message}` : message,
  );
  return lines.join("\n") || null;
}

function outcomeOf({ done, problems }: RunResult) {
  if (problems.length === 0) return "success";
  return done > 0 ? "partial" : "failure";
}

/** 执行一次任务，并记下什么时候开始、什么时候结束和结果。抛出的错误记录后继续抛出。 */
export async function trackRun<T extends RunResult>(
  db: Database,
  run: { kind: JobKind; accountId?: number; signal: AbortSignal },
  work: () => Promise<T>,
): Promise<T> {
  const { kind, accountId, signal } = run;
  const [row] = await db
    .insert(jobRuns)
    .values({ kind, accountId, startedAt: new Date() })
    .returning({ id: jobRuns.id });
  const finish = (values: Partial<typeof jobRuns.$inferInsert>) =>
    db
      .update(jobRuns)
      .set({ ...values, finishedAt: new Date() })
      // 停止超时的任务可能已经由新的进程标为中断。
      .where(and(eq(jobRuns.id, row!.id), isNull(jobRuns.finishedAt)));
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await finish(
      signal.aborted
        ? { outcome: "interrupted" }
        : { outcome: "failure", failed: 1, error: describeError(error) },
    );
    throw error;
  }
  const { done, problems } = result;
  await finish({
    outcome: outcomeOf(result),
    done,
    failed: problems.length,
    error: summarize(problems),
  });
  return result;
}

/** 启动时调用。上一个进程没有做完的，不会再有结果了。 */
export async function closeInterruptedRuns(db: Database) {
  await db
    .update(jobRuns)
    .set({ outcome: "interrupted", finishedAt: new Date() })
    .where(isNull(jobRuns.finishedAt));
}

export async function pruneRuns(db: Database, now = new Date()) {
  await db.delete(jobRuns).where(lt(jobRuns.startedAt, new Date(now.getTime() - RETENTION)));
}

/** 汇率从什么时候开始一直没有取全。最近一次成功了就是空。 */
export async function ratesFailingSince(tx: Transaction) {
  const ofRates = eq(jobRuns.kind, "rates");
  const lastSuccess = tx
    .select({ id: max(jobRuns.id) })
    .from(jobRuns)
    .where(and(ofRates, eq(jobRuns.outcome, "success")));
  const [failed] = await tx
    .select({ since: min(jobRuns.startedAt) })
    .from(jobRuns)
    .where(
      and(
        ofRates,
        inArray(jobRuns.outcome, ["partial", "failure"]),
        gt(jobRuns.id, sql`coalesce((${lastSuccess}), 0)`),
      ),
    );
  return failed?.since ?? null;
}

export interface RunFilter {
  kind?: JobKind;
  /** 只看失败和部分失败的。中断的会自动重新执行，不算失败。 */
  onlyFailed: boolean;
  page: number;
  pageSize: number;
}

/** 一页运行记录，新的在前。页码超出范围时给最后一页。 */
export async function listRuns(tx: Transaction, filter: RunFilter) {
  const where = and(
    filter.kind && eq(jobRuns.kind, filter.kind),
    filter.onlyFailed ? inArray(jobRuns.outcome, ["partial", "failure"]) : undefined,
  );
  const count = await tx.$count(jobRuns, where);
  const pageCount = Math.max(1, Math.ceil(count / filter.pageSize));
  const page = Math.min(filter.page, pageCount);
  const rows = await tx
    .select({ run: jobRuns, account: accounts.name })
    .from(jobRuns)
    .leftJoin(accounts, eq(accounts.id, jobRuns.accountId))
    .where(where)
    .orderBy(desc(jobRuns.id))
    .limit(filter.pageSize)
    .offset((page - 1) * filter.pageSize);
  return { count, page, pageCount, runs: rows.map(({ run, account }) => ({ ...run, account })) };
}

/** 每种任务最近一次有结果的运行，以及正在运行的。 */
export async function latestRuns(tx: Transaction) {
  const finished = await tx
    .selectDistinctOn([jobRuns.kind])
    .from(jobRuns)
    .where(isNotNull(jobRuns.finishedAt))
    .orderBy(jobRuns.kind, desc(jobRuns.id));
  const running = await tx.select().from(jobRuns).where(isNull(jobRuns.finishedAt));
  return { finished, running };
}
