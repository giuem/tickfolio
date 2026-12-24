import { createServerFn } from "@tanstack/solid-start";
import { z } from "zod";
import { getDb } from "../db/client";
import { jobKind } from "../db/schema";
import { readConsistently } from "../portfolio/read";
import { getProvider } from "../providers/registry";
import { getJobs } from "./engine";
import { listRuns } from "./runs";
import { getJobStatus } from "./status";

const RUNS_PER_PAGE = 20;

export const loadJobs = createServerFn()
  .validator(
    z.object({
      kind: z.enum(jobKind.enumValues).optional(),
      onlyFailed: z.boolean(),
      page: z.number().int().positive(),
    }),
  )
  .handler(async ({ data }) => {
    const jobs = getJobs();
    const syncing = await jobs.syncingAccounts();
    const { requested, nextRatesAt } = jobs;
    return readConsistently(getDb(), async (tx) => {
      const now = new Date();
      const engine = { syncing, requested, nextRatesAt };
      const { runs, ...paging } = await listRuns(tx, { ...data, pageSize: RUNS_PER_PAGE });
      return {
        now: now.toISOString(),
        status: await getJobStatus(tx, getProvider, engine, now),
        history: {
          ...paging,
          runs: runs.map(({ startedAt, finishedAt, outcome, error, account, ...run }) => ({
            ...run,
            startedAt: startedAt.toISOString(),
            /** 用了多少毫秒。正在运行的没有。 */
            duration: finishedAt ? finishedAt.getTime() - startedAt.getTime() : undefined,
            outcome: outcome ?? undefined,
            error: error ?? undefined,
            account: account ?? undefined,
          })),
        },
      };
    });
  });

export type Jobs = Awaited<ReturnType<typeof loadJobs>>;
export type JobStatus = Jobs["status"];
export type Run = Jobs["history"]["runs"][number];

/** 马上执行一次，不等它完成。 */
export const rerunJob = createServerFn({ method: "POST" })
  .validator(
    z.object({
      kind: z.enum(["prices", "rates", "recompute"]),
      onlyFailed: z.boolean().optional(),
    }),
  )
  .handler(({ data: { kind, onlyFailed } }) => {
    getJobs().rerun(kind, { onlyFailed });
  });
