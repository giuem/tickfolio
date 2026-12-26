import { setTimeout as sleep } from "node:timers/promises";
import { createServerFn } from "@tanstack/solid-start";
import { getRequest } from "@tanstack/solid-start/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { addDays, toDay } from "../calendar";
import { getDb } from "../db/client";
import { accounts, instrumentKind, syncSchedule } from "../db/schema";
import { currentDisplay } from "../display";
import { isPastDay, parseNumber, PAST_DAY_ERROR, tagName } from "../input";
import { getJobs } from "../jobs/engine";
import { publicOrigin } from "../origin";
import { present } from "../portfolio/present";
import { listTags, setAccountTags } from "../portfolio/tags";
import { searchInstruments } from "../prices/search";
import { sourcesFor } from "../prices/sources";
import { toProviderError } from "../providers/errors";
import { manual } from "../providers/manual";
import { listProviders } from "../providers/registry";
import type { InstrumentRef, PositionProvider } from "../providers/types";
import { itemOf, shortId } from "./account-item";
import { findEarliestDay, requestBackfill, retryBackfill, stopBackfill } from "./backfill";
import { getSyncDeps } from "./deps";
import { deleteAccount, intervalOf, listAccounts, setEnabled, updateSettings } from "./manage";
import { createManualAccount, listManualHoldings, saveManualEntry } from "./manual";
import { startOAuth } from "./oauth";
import { listQuotas } from "./quotas";
import { waitFor } from "./schedule";
import { replaceSharedCredentials } from "./shared-credentials";
import { connectAccount, findAccount, reconnectAccount, reusableInput } from "./sync";

const schedules = syncSchedule.enumValues;
const accountId = z.number().int().positive();
const name = z.string().trim().min(1).max(50);
const settings = z.object({ name, schedule: z.enum(schedules), recordCashFlows: z.boolean() });

/** 列表里显示的连接方式，例如“API key”。 */
function connectionOf({ auth }: PositionProvider) {
  switch (auth.type) {
    case "oauth":
      return "OAuth";
    case "none":
      return "手动";
    case "fields":
      return auth.fields[0]?.label ?? "";
  }
}

function describeProvider(provider: PositionProvider) {
  const { id, name, help, auth } = provider;
  const defaultInterval = intervalOf(provider, "default");
  return {
    id,
    name,
    help,
    auth: auth.type,
    fields: auth.type === "fields" ? auth.fields : [],
    /** 能补接入以前的历史时，给出说明。 */
    historyNote: provider.history?.note,
    /** 可以选的更新频率和实际间隔。平台限制下和默认一样的不重复列出。 */
    schedules: schedules
      .map((schedule) => ({ schedule, interval: intervalOf(provider, schedule) }))
      .filter(({ schedule, interval }) => schedule === "default" || interval !== defaultInterval),
  };
}

export const loadSources = createServerFn().handler(async () => {
  const syncing = await getJobs().syncingAccounts();
  const display = currentDisplay();
  const rows = await listAccounts(getSyncDeps(), display.currency);
  return {
    settings: display,
    now: new Date().toISOString(),
    tags: await listTags(getDb()),
    providers: listProviders().map(describeProvider),
    accounts: present(
      rows.map((account) => ({
        id: account.id,
        name: account.name,
        providerId: account.providerId,
        providerName: account.provider.name,
        /** 例如 UID、钱包地址。隐藏金额时地址只给出简写，因为用完整的地址可以查到余额。 */
        platformIds: account.platformIds.map((id) => {
          const short = shortId(id);
          return { short, full: display.hidden && short !== id ? undefined : id };
        }),
        connection: connectionOf(account.provider),
        isManual: account.provider.auth.type === "none",
        status: account.status,
        schedule: account.schedule,
        recordCashFlows: account.recordCashFlows,
        interval: account.interval,
        lastSuccessAt: account.lastSuccessAt?.toISOString(),
        lastError: account.lastError ?? undefined,
        // 核对总额的提醒里写有金额。
        warnings: display.hidden
          ? account.warnings.map((warning) => warning.replace(/\$[\d,.]+/g, "$ ••••"))
          : account.warnings,
        value: account.value,
        busy: syncing.has(account.id) ? "syncing" : account.settling ? "settling" : undefined,
        history: account.history,
        /** 补历史时默认往前补一年。 */
        suggestedSince: account.history.since && addDays(account.history.since, -365),
        backfill: account.backfill && {
          since: account.backfill.since,
          isFinished: account.backfill.finishedAt !== null,
          lastError: account.backfill.lastError ?? undefined,
        },
      })),
      display,
    ),
  };
});

export type Sources = Awaited<ReturnType<typeof loadSources>>;
export type Source = Sources["accounts"][number];
export type ProviderInfo = Sources["providers"][number];

export type ConnectResult = { connected: number } | { redirect: string } | { error: string };

function explain(error: unknown) {
  if (error instanceof z.ZodError) return "填写的内容格式不对，请检查后重试。";
  const reason = toProviderError(error);
  if (reason !== error) console.error("连接失败", error);
  return reason === error ? reason.message : "连接时出现意外错误，请稍后再试。";
}

const input = z.record(z.string(), z.string().max(5_000));

async function attempt(connect: () => Promise<ConnectResult>): Promise<ConnectResult> {
  try {
    return await connect();
  } catch (error) {
    return { error: explain(error) };
  }
}

/** 添加同一个平台的几个账户，成功的马上保存。返回每个账户的结果，顺序和 sources 一致。 */
export const connectSources = createServerFn({ method: "POST" })
  .validator(
    settings.omit({ name: true }).extend({
      providerId: z.string(),
      sources: z.array(z.object({ name, input })).min(1).max(100),
      /** 沿用这个账户的 API key。 */
      reuseFrom: accountId.optional(),
    }),
  )
  .handler(({ data: { providerId, sources, reuseFrom, ...shared } }) => {
    const deps = getSyncDeps();
    const provider = deps.findProvider(providerId);
    const connect = async ({ name, input }: (typeof sources)[number]): Promise<ConnectResult> => {
      switch (provider.auth.type) {
        case "none":
          return { connected: await createManualAccount(deps.db, name) };
        case "oauth": {
          const origin = publicOrigin(getRequest());
          return {
            redirect: await startOAuth(deps, { origin, provider: providerId, name, ...shared }),
          };
        }
        case "fields": {
          const reused = reuseFrom && (await reusableInput(deps, provider, reuseFrom));
          const credentials = { ...reused, ...input };
          const connected = await connectAccount(deps, provider, { name, ...shared }, credentials);
          getJobs().settleInBackground(connected);
          return { connected };
        }
      }
    };
    return Promise.all(sources.map((source) => attempt(() => connect(source))));
  });

/** 用新的凭证重新连接。历史数据不变。 */
export const reconnectSource = createServerFn({ method: "POST" })
  .validator(z.object({ accountId, input }))
  .handler(({ data: { accountId, input } }) =>
    attempt(async () => {
      const deps = getSyncDeps();
      const { providerId } = await findAccount(deps, accountId);
      if (deps.findProvider(providerId).auth.type === "oauth") {
        const origin = publicOrigin(getRequest());
        return { redirect: await startOAuth(deps, { origin, accountId }) };
      }
      await reconnectAccount(deps, accountId, input);
      getJobs().settleInBackground(accountId);
      return { connected: accountId };
    }),
  );

/** 几个账户共用的凭证，例如 Zerion API key，以及哪些账户在用。 */
export const loadSharedCredentials = createServerFn().handler(async () => {
  const rows = await getDb()
    .select({
      name: accounts.name,
      providerId: accounts.providerId,
      status: accounts.status,
      quota: accounts.quota,
    })
    .from(accounts)
    .orderBy(accounts.createdAt, accounts.id);
  return listProviders().flatMap((provider) => {
    const item = itemOf(provider);
    if (provider.auth.type !== "fields" || !item) return [];
    const owned = rows.filter(({ providerId }) => providerId === provider.id);
    return {
      providerId: provider.id,
      providerName: provider.name,
      fields: provider.auth.fields.filter((field) => field !== item),
      names: owned.map(({ name }) => name),
      quotas: listQuotas(owned, new Date()),
      quotaNote: provider.quotaNote,
    };
  });
});

export type SharedCredentials = Awaited<ReturnType<typeof loadSharedCredentials>>[number];

/** 把一个平台所有账户共用的凭证一起换掉。 */
export const replaceCredentials = createServerFn({ method: "POST" })
  .validator(z.object({ providerId: z.string(), input }))
  .handler(async ({ data }): Promise<{ replaced: number } | { error: string }> => {
    const deps = getSyncDeps();
    try {
      const provider = deps.findProvider(data.providerId);
      const replaced = await replaceSharedCredentials(deps, provider, data.input);
      await getJobs().enqueueDue();
      return { replaced };
    } catch (error) {
      return { error: explain(error) };
    }
  });

/** 更新一个账户。返回不能更新的原因。 */
export const syncSource = createServerFn({ method: "POST" })
  .validator(z.object({ accountId }))
  .handler(async ({ data }): Promise<{ error?: string }> => {
    const result = await getJobs().requestSync(data.accountId);
    if (result.state === "syncing") return {};
    if (result.state === "unavailable") return { error: "这个账户现在不能更新。" };
    return { error: `刚刚更新过，请过 ${waitFor(result.retryAt)}再试。` };
  });

/** 更新所有可以更新的账户。刚更新过的跳过。 */
export const syncAllSources = createServerFn({ method: "POST" }).handler(async () => {
  const rows = await getDb()
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.status, "active"));
  await Promise.all(rows.map(({ id }) => getJobs().requestSync(id)));
});

export const saveSourceSettings = createServerFn({ method: "POST" })
  .validator(settings.extend({ accountId }))
  .handler(async ({ data: { accountId, ...values } }) => {
    await updateSettings(getSyncDeps(), accountId, values);
    // 改了要不要记录出入金时要重算，不等下一轮。
    void getJobs().refreshNewInstruments();
  });

/** 设置账户的全部标签，还没有的顺便新建。 */
export const saveSourceTags = createServerFn({ method: "POST" })
  .validator(z.object({ accountId, tags: z.array(tagName).max(20) }))
  .handler(({ data }) => setAccountTags(getDb(), data.accountId, data.tags));

export const enableSource = createServerFn({ method: "POST" })
  .validator(z.object({ accountId, enabled: z.boolean() }))
  .handler(async ({ data }) => {
    await setEnabled(getSyncDeps(), data.accountId, data.enabled);
    if (data.enabled) await getJobs().enqueueDue();
  });

export const removeSource = createServerFn({ method: "POST" })
  .validator(z.object({ accountId }))
  .handler(({ data }) => deleteAccount(getDb(), data.accountId));

/** 在后台补接入以前的历史。 */
export const startBackfill = createServerFn({ method: "POST" })
  .validator(z.object({ accountId, since: z.string() }))
  .handler(async ({ data: { accountId, since } }): Promise<{ error?: string }> => {
    const deps = getSyncDeps();
    const account = await findAccount(deps, accountId);
    if (!deps.findProvider(account.providerId).history) return { error: "这个平台不能补历史。" };
    if (!isPastDay(since)) return { error: PAST_DAY_ERROR };
    await requestBackfill(deps.db, accountId, since);
    void getJobs().runBackfills();
    return {};
  });

/** 问平台最早能补到哪天。 */
export const loadEarliestDay = createServerFn({ method: "POST" })
  .validator(z.object({ accountId }))
  .handler(async ({ data }): Promise<{ day: string } | { error: string }> => {
    try {
      const day = await findEarliestDay(getSyncDeps(), data.accountId);
      return day ? { day } : { error: "平台没有更早的数据，不用再补了。" };
    } catch (error) {
      return { error: explain(error) };
    }
  });

/** 上次没有成功的，不等到自动重试的时间，马上接着补。返回不能重试的原因。 */
export const resumeBackfill = createServerFn({ method: "POST" })
  .validator(z.object({ accountId }))
  .handler(async ({ data }): Promise<{ error?: string }> => {
    const blockedUntil = await retryBackfill(getDb(), data.accountId);
    if (blockedUntil) return { error: `平台请求过于频繁，请过 ${waitFor(blockedUntil)}再试。` };
    void getJobs().runBackfills();
    return {};
  });

export const cancelBackfill = createServerFn({ method: "POST" })
  .validator(z.object({ accountId }))
  .handler(({ data }) => stopBackfill(getDb(), data.accountId));

const instrument = z.object({
  kind: z.enum(instrumentKind.enumValues),
  symbol: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  market: z.string().max(50).optional(),
  contractAddress: z.string().max(100).nullish(),
  currency: z.string().regex(/^[A-Z]{3,4}$/),
}) satisfies z.ZodType<InstrumentRef>;

export const loadManualAccount = createServerFn()
  .validator(z.object({ accountId }))
  .handler(async ({ data }) => {
    const db = getDb();
    const [account] = await db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(and(eq(accounts.id, data.accountId), eq(accounts.providerId, manual.id)));
    if (!account) return undefined;
    const display = currentDisplay();
    const holdings = await listManualHoldings(db, account.id);
    return {
      ...account,
      settings: display,
      today: toDay(new Date()),
      holdings: holdings.map(({ instrument: ref, quantity, amount, price, value }) => ({
        instrument: ref,
        /** 有行情，价格自动更新。 */
        isListed: ref.kind === "cash" || sourcesFor(toInstrument(ref)).length > 0,
        /** 隐藏金额时不给出数量，因为乘上公开的价格就是金额。 */
        held: display.hidden
          ? undefined
          : quantity
            ? { mode: "quantity" as const, value: quantity.toString() }
            : { mode: "amount" as const, value: amount!.toString() },
        price: price && { ...price, value: price.value.toString() },
        value: value && (display.hidden ? "0" : value[display.currency].toString()),
      })),
    };
  });

const toInstrument = ({ kind, symbol, market = "", contractAddress = null }: InstrumentRef) => ({
  kind,
  symbol,
  market,
  contractAddress,
});

export type ManualAccount = NonNullable<Awaited<ReturnType<typeof loadManualAccount>>>;
export type ManualHoldingView = ManualAccount["holdings"][number];

export const searchAssets = createServerFn()
  .validator(z.object({ query: z.string().max(50) }))
  .handler(async ({ data }): Promise<{ results: InstrumentRef[]; problem?: string }> => {
    try {
      const { results, isPartial } = await searchInstruments({ fetch }, data.query);
      return { results, problem: isPartial ? "结果可能不全，可以稍后再搜一次。" : undefined };
    } catch (error) {
      console.error("搜索资产失败", error);
      return { results: [], problem: "暂时搜索不了，请稍后再试。" };
    }
  });

const entryRequest = z.object({
  accountId,
  instrument,
  day: z.string(),
  /** quantity 是数量，amount 是总金额。 */
  mode: z.enum(["quantity", "amount"]),
  value: z.string(),
  price: z.string().optional(),
});
export type EntryRequest = z.infer<typeof entryRequest>;

/** 新资产要先取价格。等不到时先返回，价格取到后页面会自动更新。 */
const PRICE_WAIT = 8_000;

export const saveEntry = createServerFn({ method: "POST" })
  .validator(entryRequest)
  .handler(async ({ data }): Promise<{ error?: string }> => {
    const { day, instrument: ref } = data;
    const value = parseNumber(data.value);
    if (!value) return { error: `${data.mode === "quantity" ? "数量" : "金额"}要填数字。` };
    const price = data.price === undefined ? undefined : parseNumber(data.price);
    if (data.price !== undefined && !price?.gte(0)) return { error: "单价要填不小于 0 的数字。" };
    if (!isPastDay(day)) return { error: PAST_DAY_ERROR };
    const deps = getSyncDeps();
    const account = await findAccount(deps, data.accountId);
    if (account.providerId !== manual.id) return { error: "只有手动录入的账户可以修改持仓。" };
    await saveManualEntry(deps, account.id, {
      instrument: ref,
      day,
      holding:
        data.mode === "quantity" ? { quantity: value } : { amount: value, currency: ref.currency },
      price,
    });
    await Promise.race([
      getJobs().settleHistory(day),
      sleep(PRICE_WAIT, undefined, { ref: false }),
    ]);
    return {};
  });
