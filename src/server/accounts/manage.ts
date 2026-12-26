import { and, count, eq, min, ne, sql, sum } from "drizzle-orm";
import { z } from "zod";
import { toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, backfills, cashFlows, dailyValues, snapshots, syncSchedule } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "../portfolio/calculate";
import { BEGINNING, lockAccount, markStale } from "../portfolio/stale";
import type { PositionProvider } from "../providers/types";
import { findGaps } from "./backfill";
import { syncInterval } from "./schedule";

type Account = typeof accounts.$inferSelect;
type Schedule = Account["schedule"];

export const accountSettings = z.object({
  name: z.string().trim().min(1).max(50),
  schedule: z.enum(syncSchedule.enumValues).describe("自动更新的频率，manual 是只手动更新。"),
  recordCashFlows: z
    .boolean()
    .describe("自动识别的充值和提现算不算投入。不算时当作已有资产，投入由用户自己录。"),
});

interface ManageDeps {
  db: Database;
  findProvider: (id: string) => PositionProvider;
}

/** 自动更新的间隔，单位是毫秒。手动录入和只手动更新的没有间隔。 */
export const intervalOf = (provider: PositionProvider, schedule: Schedule) =>
  provider.auth.type === "none" ? undefined : syncInterval(schedule, provider.schedule);

type Identity = Pick<Account, "id" | "name" | "providerId" | "platformIds">;

/** 开始检查重复之前就添加了两次的账户，只能提醒用户自己删除。 */
function duplicateWarnings(account: Identity, all: readonly Identity[]) {
  return all
    .filter(
      ({ id, providerId, platformIds }) =>
        id !== account.id &&
        providerId === account.providerId &&
        platformIds.some((platformId) => account.platformIds.includes(platformId)),
    )
    .map(({ name }) => `和“${name}”是同一个账户，资产重复计算了，请删除其中一个。`);
}

/** 列出账户、现在的金额和历史记录的数量。 */
export async function listAccounts({ db, findProvider }: ManageDeps, currency: DisplayCurrency) {
  const today = toDay(new Date());
  const rows = await db.select().from(accounts).orderBy(accounts.createdAt, accounts.id);
  // 过了零点还没有算到今天时，先用最后算过的那天。
  const valueDay = sql`case when ${accounts.computedThrough} >= ${today} then ${today}::date else (
    select max(latest.date) from daily_values latest where latest.account_id = ${accounts.id}
  ) end`;
  const values = await db
    .select({
      accountId: dailyValues.accountId,
      value: sum(dailyValues.value).mapWith((value: string) => new Decimal(value)),
    })
    .from(dailyValues)
    .innerJoin(
      accounts,
      and(eq(accounts.id, dailyValues.accountId), eq(dailyValues.date, valueDay)),
    )
    .where(eq(dailyValues.currency, currency))
    .groupBy(dailyValues.accountId);
  const taken = await db
    .select({ id: snapshots.accountId, first: min(snapshots.takenAt), count: count() })
    .from(snapshots)
    .groupBy(snapshots.accountId);
  const moved = await db
    .select({ id: cashFlows.accountId, count: count() })
    .from(cashFlows)
    .where(ne(cashFlows.amount, "0"))
    .groupBy(cashFlows.accountId);

  const tasks = await db.select().from(backfills);

  const gaps = new Map(
    await Promise.all(
      rows.map(async ({ id, providerId }) => {
        const found = await findGaps(db, id, findProvider(providerId));
        return [id, found.flatMap(({ days }) => days)] as const;
      }),
    ),
  );

  return rows.map(({ credentials: _credentials, ...account }) => {
    const provider = findProvider(account.providerId);
    const history = taken.find((row) => row.id === account.id);
    return {
      ...account,
      provider,
      warnings: [...account.warnings, ...duplicateWarnings(account, rows)],
      interval: intervalOf(provider, account.schedule),
      /** 有新数据还没有算进金额。 */
      settling: account.computedThrough !== null && account.computedThrough < today,
      value: values.find((row) => row.accountId === account.id)?.value ?? new Decimal(0),
      history: {
        since: history?.first ? toDay(history.first) : undefined,
        snapshots: history?.count ?? 0,
        cashFlows: moved.find((row) => row.id === account.id)?.count ?? 0,
        /** 中间没有数据的日子，可以补上。 */
        missing: gaps.get(account.id) ?? [],
      },
      backfill: tasks.find((row) => row.accountId === account.id),
    };
  });
}

async function changeAccount(
  { db, findProvider }: ManageDeps,
  accountId: number,
  change: (account: Account, provider: PositionProvider) => Partial<Account>,
) {
  await db.transaction(async (tx) => {
    const owned = eq(accounts.id, accountId);
    // 更新和重算也是先拿这把锁，再改账户，顺序相同才不会互相等待。
    await lockAccount(tx, accountId);
    const [account] = await tx.select().from(accounts).where(owned).for("update");
    if (!account) return;
    const changes = change(account, findProvider(account.providerId));
    if (Object.keys(changes).length > 0) await tx.update(accounts).set(changes).where(owned);
    const { recordCashFlows = account.recordCashFlows } = changes;
    if (recordCashFlows !== account.recordCashFlows) await markStale(tx, BEGINNING, owned);
  });
}

/**
 * 修改名称、更新频率，以及要不要记录出入金，没有给出的不变。新的频率从上次成功更新开始算。
 * 改了要不要记录时，全部历史都要重算，由后台完成。
 */
export function updateSettings(
  deps: ManageDeps,
  accountId: number,
  settings: Partial<z.infer<typeof accountSettings>>,
) {
  return changeAccount(deps, accountId, (account, provider) => {
    const { schedule = account.schedule } = settings;
    if (account.schedule === schedule || account.status !== "active") return settings;
    const interval = intervalOf(provider, schedule);
    const last = account.lastSuccessAt ?? new Date();
    return { ...settings, nextSyncAt: interval ? new Date(last.getTime() + interval) : null };
  });
}

/** 停用后不再更新，资产仍按最后一次的持仓计入。重新启用时马上更新一次。 */
export function setEnabled(deps: ManageDeps, accountId: number, enabled: boolean) {
  return changeAccount(deps, accountId, (account) => {
    if (!enabled) return { status: "disabled", nextSyncAt: null };
    if (account.status !== "disabled") return {};
    return { status: "active", failureCount: 0, nextSyncAt: new Date() };
  });
}

/** 连同持仓记录、出入金和每日数据一起删除。 */
export async function deleteAccount(db: Database, accountId: number) {
  await db.delete(accounts).where(eq(accounts.id, accountId));
}
