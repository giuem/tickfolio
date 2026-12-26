import { createServerFn } from "@tanstack/solid-start";
import { z } from "zod";
import { toDay } from "../calendar";
import { getDb } from "../db/client";
import { currentDisplay } from "../display";
import { getJobs } from "../jobs/engine";
import { getProvider } from "../providers/registry";
import { correctCashFlow, correctionRequest, getCashFlows } from "./cash-flows";
import {
  contributionRequest,
  loadTargets,
  recordContribution,
  removeContribution,
} from "./contributions";
import { present } from "./present";
import { readConsistently } from "./read";
import { deleteTag, saveTag, tagRequest } from "./tags";
import { filterInput } from "../../ui/account-filter";

const id = z.number().int().positive();
type Outcome = { error?: string };

export const submitTag = createServerFn({ method: "POST" })
  .validator(tagRequest)
  .handler(async ({ data }): Promise<Outcome> => ({ error: await saveTag(getDb(), data) }));

export const removeTag = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }): Promise<Outcome> => ({ error: await deleteTag(getDb(), data.id) }));

const FLOWS_PER_PAGE = 10;

export const loadCashFlows = createServerFn({ method: "GET" })
  .validator(z.object({ page: id, ...filterInput }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const result = await readConsistently(getDb(), (tx) =>
      getCashFlows(tx, { currency: settings.currency, pageSize: FLOWS_PER_PAGE, ...data }),
    );
    // 录入时填的金额是原文，不会按比例缩放，所以隐藏金额时不给出。
    const flows = settings.hidden
      ? result.flows.map((flow) => ({ ...flow, entry: undefined }))
      : result.flows;
    return {
      settings,
      today: toDay(new Date()),
      targets: await loadTargets(getDb(), getProvider),
      result: present({ ...result, flows }, settings),
    };
  });

export type CashFlowPage = Awaited<ReturnType<typeof loadCashFlows>>;
export type Flow = CashFlowPage["result"]["flows"][number];
export type Targets = CashFlowPage["targets"];

export const correctFlow = createServerFn({ method: "POST" })
  .validator(correctionRequest)
  .handler(({ data: { target, category } }) =>
    correctCashFlow({ db: getDb(), findProvider: getProvider }, target, category),
  );

export const saveContribution = createServerFn({ method: "POST" })
  .validator(contributionRequest)
  .handler(async ({ data }): Promise<Outcome> => {
    const saved = await recordContribution({ db: getDb(), jobs: getJobs() }, data);
    return "error" in saved ? saved : {};
  });

export const deleteContribution = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }) => {
    await removeContribution(getDb(), data.id);
  });
