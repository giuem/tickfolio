import { inArray, isNull, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { cashFlows, incomes, instruments, positions, snapshots } from "../db/schema";
import { toDay } from "../calendar";
import { savePlatformPrices } from "../prices/platform";
import type {
  InstrumentRef,
  ProviderCashFlow,
  ProviderIncome,
  ProviderPosition,
} from "../providers/types";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const refKey = (
  ref: Pick<InstrumentRef, "kind" | "market" | "symbol"> & { contractAddress?: string | null },
) => JSON.stringify([ref.kind, ref.market ?? "", ref.symbol, ref.contractAddress ?? null]);

/** 找到或新建资产，返回按引用查 id 的函数。 */
export async function ensureInstruments(tx: Transaction, refs: InstrumentRef[]) {
  const unique = new Map(refs.map((ref) => [refKey(ref), ref]));
  if (unique.size === 0) return () => undefined as never;
  // 按固定顺序写入，几个账户同时同步时不会互相死锁。
  const ordered = [...unique].toSorted(([a], [b]) => (a < b ? -1 : 1));
  const rows = await tx
    .insert(instruments)
    .values(ordered.map(([, ref]) => ref))
    .onConflictDoUpdate({
      target: [
        instruments.kind,
        instruments.market,
        instruments.symbol,
        instruments.contractAddress,
      ],
      // 不改内容，只是为了让已有的行也返回 id。
      set: { name: sql`${instruments.name}` },
    })
    .returning();
  const ids = new Map(rows.map((row) => [refKey(row), row.id]));
  return (ref: InstrumentRef) => ids.get(refKey(ref))!;
}

/** 同一资产分布在多个子账户时合并成一行，数量为零的不保存。DeFi 仓位里的存款和借款不能抵消。 */
function mergePositions(items: ProviderPosition[], idOf: (ref: InstrumentRef) => number) {
  const merged = new Map<string, { instrumentId: number; position: ProviderPosition }>();
  for (const position of items) {
    const instrumentId = idOf(position.instrument);
    const isDebt = "quantity" in position && position.quantity.isNegative();
    const key = JSON.stringify([
      instrumentId,
      position.group && { key: position.group.key, isDebt },
    ]);
    const existing = merged.get(key)?.position;
    merged.set(key, { instrumentId, position: existing ? add(existing, position) : position });
  }
  return [...merged.values()].filter(({ position }) =>
    "quantity" in position ? !position.quantity.isZero() : !position.amount.isZero(),
  );
}

function add(a: ProviderPosition, b: ProviderPosition): ProviderPosition {
  if ("quantity" in a && "quantity" in b) {
    const quantity = a.quantity.plus(b.quantity);
    // 有一处不知道成本，合起来的也就不知道。
    const unitCost =
      a.unitCost && b.unitCost && !quantity.isZero()
        ? a.quantity.times(a.unitCost).plus(b.quantity.times(b.unitCost)).div(quantity)
        : undefined;
    return { ...a, quantity, price: a.price ?? b.price, unitCost };
  }
  if ("amount" in a && "amount" in b && a.amountCurrency === b.amountCurrency) {
    return { ...a, amount: a.amount.plus(b.amount) };
  }
  throw new Error(`${a.instrument.symbol} 的几条持仓口径不同，无法合并`);
}

/** 写入一份完整快照。必须和账户状态的更新放在同一个事务里。 */
export async function writeSnapshot(
  tx: Transaction,
  snapshot: {
    accountId: number;
    takenAt: Date;
    source: (typeof snapshots.$inferInsert)["source"];
    positions: ProviderPosition[];
  },
) {
  const { positions: items, ...values } = snapshot;
  const idOf = await ensureInstruments(
    tx,
    items.map((item) => item.instrument),
  );
  const [row] = await tx.insert(snapshots).values(values).returning({ id: snapshots.id });
  const merged = mergePositions(items, idOf);
  const rows = merged.map(({ instrumentId, position }) => {
    const shared = {
      snapshotId: row!.id,
      instrumentId,
      groupKey: position.group?.key,
      groupName: position.group?.name,
    };
    if ("amount" in position) {
      const { amount, amountCurrency } = position;
      return { ...shared, amount: amount.toString(), amountCurrency };
    }
    const { quantity, price, unitCost, instrument } = position;
    return {
      ...shared,
      quantity: quantity.toString(),
      unitCost: unitCost?.toString(),
      ...(price && {
        amount: quantity.times(price).toString(),
        amountCurrency: instrument.currency,
      }),
    };
  });
  if (rows.length > 0) await tx.insert(positions).values(rows);
  const quotes = merged.flatMap(({ instrumentId, position }) =>
    "quantity" in position && position.price
      ? [{ instrumentId, price: position.price, currency: position.instrument.currency }]
      : [],
  );
  await savePlatformPrices(tx, snapshot.takenAt, quotes);
  return row!.id;
}

/** 重复同步时，平台流水号相同的记录保持不变。返回新增记录的日期。 */
export async function writePlatformCashFlows(
  tx: Transaction,
  accountId: number,
  flows: ProviderCashFlow[],
) {
  if (flows.length === 0) return [];
  const idOf = await ensureInstruments(
    tx,
    flows.map((flow) => flow.instrument),
  );
  const rows = await tx
    .insert(cashFlows)
    .values(
      flows.map((flow) => ({
        accountId,
        date: toDay(flow.occurredAt),
        occurredAt: flow.occurredAt,
        amount: flow.amount.toString(),
        instrumentId: idOf(flow.instrument),
        source: "platform" as const,
        externalId: flow.externalId,
      })),
    )
    .onConflictDoNothing({ target: [cashFlows.accountId, cashFlows.externalId] })
    .returning({ day: cashFlows.date });
  return rows.map((row) => row.day);
}

/** 每条有 7 个参数，Postgres 一条语句最多 65535 个。 */
const INCOME_BATCH = 5_000;

/** 重复同步时，平台流水号相同的记录保持不变，只补上原来没有认出来的资产。 */
export async function writeIncomes(tx: Transaction, accountId: number, items: ProviderIncome[]) {
  // 只关联已经有的资产。分红来自持有过的资产，找不到时说明写法对不上，不能新建一个没有行情的。
  const symbols = [...new Set(items.flatMap(({ instrument }) => instrument?.symbol ?? []))];
  const known = symbols.length
    ? await tx.select().from(instruments).where(inArray(instruments.symbol, symbols))
    : [];
  const idOf = new Map(known.map((row) => [refKey(row), row.id]));
  // 分段取的历史会重叠，一条语句里不能两次更新同一行。
  const unique = [...new Map(items.map((item) => [item.externalId, item])).values()];
  const rows = unique.map(({ externalId, occurredAt, kind, amount, currency, instrument }) => ({
    accountId,
    date: toDay(occurredAt),
    kind,
    amount: amount.toString(),
    currency,
    instrumentId: instrument && idOf.get(refKey(instrument)),
    externalId,
  }));
  for (let start = 0; start < rows.length; start += INCOME_BATCH) {
    await tx
      .insert(incomes)
      .values(rows.slice(start, start + INCOME_BATCH))
      .onConflictDoUpdate({
        target: [incomes.accountId, incomes.externalId],
        set: { instrumentId: sql`coalesce(${incomes.instrumentId}, excluded.instrument_id)` },
        setWhere: isNull(incomes.instrumentId),
      });
  }
}
