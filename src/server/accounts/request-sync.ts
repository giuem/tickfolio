import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { accounts } from "../db/schema";
import type { JobEngine } from "../jobs/engine";
import { waitFor } from "./schedule";

type Jobs = Pick<JobEngine, "requestSync">;

/** 开始更新一个账户，不等它完成。返回不能更新的原因。 */
export async function requestSync(jobs: Jobs, accountId: number): Promise<string | undefined> {
  const result = await jobs.requestSync(accountId);
  if (result.state === "syncing") return undefined;
  if (result.state === "unavailable") return "这个账户现在不能更新。";
  return `刚刚更新过，请过 ${waitFor(result.retryAt)}再试。`;
}

/** 更新所有可以更新的账户。刚更新过的跳过，problem 是原因。 */
export async function requestAllSyncs(db: Database, jobs: Jobs) {
  const rows = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.status, "active"));
  return Promise.all(
    rows.map(async (account) => ({ ...account, problem: await requestSync(jobs, account.id) })),
  );
}
