import { eq, min, sql } from "drizzle-orm";
import { toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, snapshots } from "../db/schema";
import { RefusedError } from "../input";
import { lockAccount, markStale } from "../portfolio/stale";
import { CredentialsError, type ProviderError, toProviderError } from "../providers/errors";
import type { PositionProvider } from "../providers/types";
import { itemOf, itemsIn } from "./account-item";
import { decryptCredentials, encryptCredentials } from "./credentials";
import { planNextSync } from "./schedule";
import { type Transaction, writeIncomes, writePlatformCashFlows, writeSnapshot } from "./snapshots";

export interface SyncDeps {
  db: Database;
  key: Buffer;
  fetch: typeof fetch;
  findProvider: (id: string) => PositionProvider;
  signal?: AbortSignal;
}

/** 平台入账可能延迟，每次多查几天，重复的记录由流水号去重。 */
const CASH_FLOW_OVERLAP = 7 * 24 * 3_600_000;

type NewAccount = Pick<typeof accounts.$inferInsert, "name" | "schedule" | "recordCashFlows">;

/** 解析用户填写的，或者 OAuth 换来的凭证。 */
function parseInput<C>(provider: PositionProvider<C>, input: unknown): C {
  if (provider.auth.type === "none") return undefined as C;
  const credentials = provider.auth.schema.parse(input);
  const item = itemOf(provider as PositionProvider);
  if (item && itemsIn(credentials, item).length !== 1) {
    throw new CredentialsError(`一个账户只能填一个${item.label}，其他的请另外添加。`);
  }
  return credentials;
}

/** 要添加的账户已经有了。 */
export class DuplicateError extends CredentialsError {}

/** 同一个账户添加两次，资产会重复计算。exceptId 是正在重新连接的账户。 */
async function assertNotAdded(
  db: Database | Transaction,
  provider: PositionProvider,
  platformIds: readonly string[],
  exceptId?: number,
) {
  if (platformIds.length === 0) return;
  const existing = await db.select().from(accounts).where(eq(accounts.providerId, provider.id));
  const owner = existing.find(
    (account) =>
      account.id !== exceptId && account.platformIds.some((id) => platformIds.includes(id)),
  );
  if (owner) throw new DuplicateError(`已经添加过了，是账户“${owner.name}”。`);
}

/** 先查重再取持仓，这样重复的钱包地址不用请求平台。其他平台取到持仓后才知道编号。 */
async function collectNew(
  deps: SyncDeps,
  provider: PositionProvider,
  credentials: unknown,
  existing?: typeof accounts.$inferSelect,
) {
  const item = itemOf(provider);
  if (item) await assertNotAdded(deps.db, provider, itemsIn(credentials, item), existing?.id);
  const since = existing && (await readSince(deps.db, existing));
  const result = await collect(deps, provider, credentials, since);
  await assertNotAdded(deps.db, provider, result.accountIds, existing?.id);
  return result;
}

/** 从平台取回一次更新需要的全部数据。任何一步失败都抛错，不返回部分结果。 */
async function collect<C>(
  deps: SyncDeps,
  provider: PositionProvider<C>,
  credentials: C,
  /** 第一次更新时为空。 */
  since?: Since,
) {
  const now = new Date();
  const signal = deps.signal ?? new AbortController().signal;
  const ctx = { credentials, fetch: deps.fetch, signal, now };
  const {
    positions,
    takenAt = now,
    warnings = [],
    accountIds = [],
    reportedTotal,
    quota,
  } = await provider.fetchPositions(ctx);
  // 第一次快照整体算入金，之前的出入金不再重复计算。
  const flows = since && (await provider.fetchCashFlows?.(ctx, { from: since.flows, to: now }));
  const items = since && (await provider.fetchIncomes?.(ctx, { from: since.incomes, to: now }));
  const incomes = items && { since: since.incomes, items };
  return {
    now,
    takenAt,
    positions,
    warnings,
    accountIds,
    reportedTotal,
    quota,
    flows: flows ?? [],
    incomes,
  };
}

async function save(
  tx: Transaction,
  accountId: number,
  result: Awaited<ReturnType<typeof collect>>,
  provider: PositionProvider,
) {
  const { now, takenAt, positions, warnings, accountIds, reportedTotal, quota, flows, incomes } =
    result;
  // 正在进行的重算没有读到这次的数据，等它结束再写，否则它会把这些日子标为已经算完。
  await lockAccount(tx, accountId);
  await writeSnapshot(tx, { accountId, takenAt, source: "sync", positions });
  const flowDays = await writePlatformCashFlows(tx, accountId, flows);
  if (incomes) await writeIncomes(tx, accountId, incomes.items);
  // 日终报表可能是上周五的，昨晚提交的提现可能今天才出现在记录里，都要从那天开始重算。
  const changedFrom = [toDay(takenAt), ...flowDays].toSorted()[0]!;
  // 用户可能在更新期间改了频率，所以以现在的设置为准。
  const [account] = await tx.select().from(accounts).where(eq(accounts.id, accountId));
  await tx
    .update(accounts)
    .set({
      ...planNextSync(account!, provider.schedule, now),
      // 凭证又能用了，例如用户在平台上改好了权限。更新期间停用的保持停用。
      status: sql`case when ${accounts.status} = 'disabled' then ${accounts.status} else 'active' end`,
      lastSuccessAt: now,
      lastError: null,
      lastErrorAt: null,
      warnings,
      // 这次没有取到时保留原来的。
      ...(accountIds.length > 0 && { platformIds: accountIds }),
      incomesSince: incomes ? earlier(account!.incomesSince, incomes.since) : null,
      reportedTotal: reportedTotal?.amount.toString() ?? null,
      reportedCurrency: reportedTotal?.currency ?? null,
      quota: quota ?? null,
    })
    .where(eq(accounts.id, accountId));
  await markStale(tx, changedFrom, eq(accounts.id, accountId));
}

const earlier = (a: Date | null, b: Date) => (a && a < b ? a : b);

/** 各种记录分别从什么时候取起。 */
interface Since {
  flows: Date;
  incomes: Date;
}

async function readSince(db: Database, account: typeof accounts.$inferSelect): Promise<Since> {
  const last = account.lastSuccessAt?.getTime() ?? 0;
  const recent = (start: Date) => new Date(Math.max(start.getTime(), last - CASH_FLOW_OVERLAP));
  const [earliest] = await db
    .select({ takenAt: min(snapshots.takenAt) })
    .from(snapshots)
    .where(eq(snapshots.accountId, account.id));
  const first = earliest?.takenAt ?? account.createdAt;
  const { incomesSince } = account;
  const isCovered = incomesSince !== null && incomesSince <= first;
  return { flows: recent(account.createdAt), incomes: isCovered ? recent(first) : first };
}

/** 先用新凭证取一次持仓，成功后才保存账户和第一份快照。 */
export async function connectAccount(
  deps: SyncDeps,
  provider: PositionProvider,
  account: NewAccount,
  input: unknown,
) {
  const credentials = parseInput(provider, input);
  const result = await collectNew(deps, provider, credentials);
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(accounts)
      .values({
        ...account,
        providerId: provider.id,
        credentials:
          provider.auth.type === "none" ? null : encryptCredentials(credentials, deps.key),
        // 从第一份快照的时刻算起，这样快照之后、连接之前的出入金也会记录。
        createdAt: result.takenAt,
      })
      .returning({ id: accounts.id });
    await save(tx, row!.id, result, provider);
    return row!.id;
  });
}

/** 添加新账户时沿用已有账户的 API key，只有每个账户各填一个的内容要另外填。 */
export async function reusableInput(
  deps: SyncDeps,
  provider: PositionProvider,
  accountId: number,
): Promise<Record<string, unknown>> {
  const { providerId } = await findAccount(deps, accountId);
  const item = itemOf(provider);
  if (providerId !== provider.id || !item) throw new Error("不能沿用这个账户的凭证");
  const credentials = await loadCredentials(deps, accountId, provider);
  const { [item.name]: _item, ...shared } = credentials as Record<string, unknown>;
  return shared;
}

/** 更换凭证，历史数据不变。新凭证不可用时抛错并保留原状。 */
export async function reconnectAccount(deps: SyncDeps, accountId: number, input: unknown) {
  const account = await findAccount(deps, accountId);
  const provider = deps.findProvider(account.providerId);
  const credentials = parseInput(provider, input);
  const result = await collectNew(deps, provider, credentials, account);
  await deps.db.transaction(async (tx) => {
    await tx
      .update(accounts)
      .set({ credentials: encryptCredentials(credentials, deps.key), status: "active" })
      .where(eq(accounts.id, accountId));
    await save(tx, accountId, result, provider);
  });
}

export async function findAccount({ db }: SyncDeps, accountId: number) {
  const [account] = await db.select().from(accounts).where(eq(accounts.id, accountId));
  if (!account) throw new RefusedError(`没有这个账户：${accountId}`);
  return account;
}

/**
 * 取出凭证，需要时先刷新令牌并立即保存。
 * 刷新期间锁住这一行：很多平台的 refresh token 只能用一次，并发刷新会让其中一个失效。
 */
export async function loadCredentials(
  deps: SyncDeps,
  accountId: number,
  provider: PositionProvider,
) {
  const { auth } = provider;
  if (auth.type === "none") return undefined;
  return deps.db.transaction(async (tx) => {
    const [account] = await tx
      .select({ credentials: accounts.credentials })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .for("update");
    const credentials = auth.schema.parse(decryptCredentials(account!.credentials!, deps.key));
    if (auth.type !== "oauth" || !auth.needsRefresh(credentials, new Date())) return credentials;
    const refreshed = await auth.refresh(credentials, { fetch: deps.fetch });
    await tx
      .update(accounts)
      .set({ credentials: encryptCredentials(refreshed, deps.key) })
      .where(eq(accounts.id, accountId));
    return refreshed;
  });
}

/** 记下失败的原因，并安排下次什么时候再试。凭证失效时不再自动重试，等用户手动更新或重新连接。 */
export async function recordFailure(
  { db, findProvider }: SyncDeps,
  account: typeof accounts.$inferSelect,
  error: ProviderError,
) {
  const now = new Date();
  await db
    .update(accounts)
    .set({
      ...planNextSync(account, findProvider(account.providerId).schedule, now, error),
      lastError: error.message,
      lastErrorAt: now,
      ...(error.kind === "rate_limited" && error.quota && { quota: error.quota }),
      // 更新期间用户可能刚好停用了账户，不要覆盖。
      ...(error.kind === "credentials" && {
        status: sql`case when ${accounts.status} = 'disabled' then ${accounts.status} else 'reauth_required' end`,
      }),
    })
    .where(eq(accounts.id, account.id));
}

/** 更新一个账户。失败时保留上一次的快照，只记录错误，并把归类后的错误返回给调用方。 */
export async function syncAccount(
  deps: SyncDeps,
  accountId: number,
): Promise<ProviderError | undefined> {
  const account = await findAccount(deps, accountId);
  const provider = deps.findProvider(account.providerId);
  try {
    const credentials = await loadCredentials(deps, accountId, provider);
    const since = await readSince(deps.db, account);
    const result = await collect(deps, provider, credentials, since);
    await deps.db.transaction((tx) => save(tx, accountId, result, provider));
    return undefined;
  } catch (cause) {
    const error = toProviderError(cause);
    console.error(`账户 ${accountId}（${provider.name}）更新失败`, error);
    await recordFailure(deps, account, error);
    return error;
  }
}
