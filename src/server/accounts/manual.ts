import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { addDays, startOfDay, toDay } from "../calendar";
import type { Database } from "../db/client";
import { accounts, instruments, positions, prices, snapshots, splits } from "../db/schema";
import { Decimal } from "../decimal";
import type { Amounts } from "../portfolio/calculate";
import { MarketData } from "../portfolio/market-data";
import { recomputeAccount, recomputeStale, type RecomputeDeps } from "../portfolio/recompute";
import { adjustForSplits, type Split } from "../portfolio/splits";
import { lockAccount, lockAllAccounts, markPriceChange } from "../portfolio/stale";
import { LEAD_DAYS } from "../prices/refresh";
import { manual } from "../providers/manual";
import type { InstrumentRef } from "../providers/types";
import { ensureInstruments, type Transaction } from "./snapshots";

/** 某一时刻持有多少。只知道总金额时没有数量。 */
type Holding = { quantity: Decimal } | { amount: Decimal; currency: string };

export interface ManualEntry {
  instrument: InstrumentRef;
  /** 从哪天开始是这个数量。早于今天就是补录。 */
  day: string;
  /** 数量或金额为 0 表示已经不再持有。 */
  holding: Holding;
  /** 没有行情的资产由用户填单价，用资产的计价货币。 */
  price?: Decimal;
}

type Row = Omit<typeof positions.$inferInsert, "id" | "snapshotId">;
type Head = { takenAt: Date; rows: Row[] };

export async function createManualAccount(db: Database, name: string) {
  const [row] = await db
    .insert(accounts)
    .values({ providerId: manual.id, name, schedule: "manual" })
    .returning({ id: accounts.id });
  return row!.id;
}

const toRow = (instrumentId: number, holding: Holding | undefined): Row[] => {
  if (!holding) return [];
  if ("quantity" in holding) {
    return holding.quantity.isZero()
      ? []
      : [{ instrumentId, quantity: holding.quantity.toString() }];
  }
  return holding.amount.isZero()
    ? []
    : [{ instrumentId, amount: holding.amount.toString(), amountCurrency: holding.currency }];
};

const isSame = ([a]: Row[], [b]: Row[]) =>
  (a?.quantity ?? null) === (b?.quantity ?? null) &&
  (a?.amount ?? null) === (b?.amount ?? null) &&
  (a?.amountCurrency ?? null) === (b?.amountCurrency ?? null);

/**
 * 记下某天起的持有数量，并在同一个事务里重算受影响的日子。
 *
 * 快照只追加。补录以前的变化时，后面的快照里如果还是旧数量，也追加一份改成新数量的，
 * 直到用户另外改过这个资产的那天为止。
 */
export async function saveManualEntry(
  deps: RecomputeDeps & { db: Database },
  accountId: number,
  { instrument, day, holding, price }: ManualEntry,
) {
  const now = new Date();
  const isToday = day === toDay(now);
  // 以前的日子按当天结束时的数量记，这样当天已经有的快照不会排在它后面。
  const takenAt = isToday ? now : new Date(startOfDay(addDays(day, 1)).getTime() - 1);

  const instrumentId = await deps.db.transaction(async (tx) => {
    // 别的账户也可能持有同一个自定义资产。
    await (price ? lockAllAccounts(tx) : lockAccount(tx, accountId));
    const id = (await ensureInstruments(tx, [instrument]))(instrument);
    const heads = await loadHeads(tx, accountId);
    const splitsOf = await loadSplits(tx, heads);
    const carry = (rows: Row[], from: Date, to: Date): Row[] =>
      rows.map((row) => {
        if (!row.quantity) return row;
        const quantity = new Decimal(row.quantity);
        const known = splitsOf.get(row.instrumentId) ?? [];
        return { ...row, quantity: adjustForSplits(quantity, known, from, to).toString() };
      });
    const append = async (at: Date, rows: Row[]) => {
      const [snapshot] = await tx
        .insert(snapshots)
        .values({ accountId, takenAt: at, source: isToday ? "manual" : "backfill" })
        .returning({ id: snapshots.id });
      if (rows.length > 0) {
        await tx
          .insert(positions)
          .values(rows.map((row) => ({ ...row, snapshotId: snapshot!.id })));
      }
    };
    const only = (rows: Row[]) => rows.filter((row) => row.instrumentId === id);
    const others = (rows: Row[]) => rows.filter((row) => row.instrumentId !== id);

    const base = heads.findLast((head) => head.takenAt <= takenAt) ?? { takenAt, rows: [] };
    const entered = toRow(id, holding);
    await append(takenAt, [...carry(others(base.rows), base.takenAt, takenAt), ...entered]);

    let changedLater: Head | undefined;
    for (const head of heads.filter((candidate) => candidate.takenAt > takenAt)) {
      if (!isSame(only(head.rows), carry(only(base.rows), base.takenAt, head.takenAt))) {
        changedLater = head;
        break;
      }
      await append(head.takenAt, [...others(head.rows), ...carry(entered, takenAt, head.takenAt)]);
    }

    if (price) await saveManualPrice(tx, { instrumentId: id, instrument, day, takenAt, price });
    // 补录的日期比已有的价格早时，让价格任务马上重新取一次。
    await tx
      .update(instruments)
      .set({ nextPriceAt: null, pricesSince: null })
      .where(and(eq(instruments.id, id), gt(instruments.pricesSince, addDays(day, -LEAD_DAYS))));
    await tx.update(accounts).set({ lastSuccessAt: now }).where(eq(accounts.id, accountId));
    await recomputeAccount({ ...deps, db: tx }, accountId, {
      from: day,
      to: changedLater && toDay(changedLater.takenAt),
    });
    if (price) await markPriceChange(tx, id, day);
    return id;
  });
  if (price) await recomputeStale(deps);
  return instrumentId;
}

/** 按时间排列的有效快照。同一时刻有几份时只取最新的。 */
async function loadHeads(tx: Transaction, accountId: number): Promise<Head[]> {
  const heads = await tx
    .selectDistinctOn([snapshots.takenAt], { id: snapshots.id, takenAt: snapshots.takenAt })
    .from(snapshots)
    .where(eq(snapshots.accountId, accountId))
    .orderBy(asc(snapshots.takenAt), desc(snapshots.id));
  return withRows(tx, heads);
}

/** 最新的一份快照，没有时为空。 */
async function loadLatestHead(tx: Transaction, accountId: number): Promise<Head | undefined> {
  const latest = await tx
    .select({ id: snapshots.id, takenAt: snapshots.takenAt })
    .from(snapshots)
    .where(eq(snapshots.accountId, accountId))
    .orderBy(desc(snapshots.takenAt), desc(snapshots.id))
    .limit(1);
  return (await withRows(tx, latest))[0];
}

/** 加上每份快照里的持仓。 */
async function withRows(tx: Transaction, heads: { id: number; takenAt: Date }[]): Promise<Head[]> {
  if (heads.length === 0) return [];
  const rows = await tx
    .select()
    .from(positions)
    .where(
      inArray(
        positions.snapshotId,
        heads.map((head) => head.id),
      ),
    )
    .orderBy(positions.id);
  const rowsOf = Map.groupBy(rows, (row) => row.snapshotId);
  return heads.map(({ id, takenAt }) => ({
    takenAt,
    rows: (rowsOf.get(id) ?? []).map(({ id: _id, snapshotId: _snapshotId, ...row }) => row),
  }));
}

async function loadSplits(tx: Transaction, heads: Head[]) {
  const held = [...new Set(heads.flatMap((head) => head.rows.map((row) => row.instrumentId)))];
  const rows =
    held.length > 0 ? await tx.select().from(splits).where(inArray(splits.instrumentId, held)) : [];
  const known = new Map<number, Split[]>();
  for (const { instrumentId, effectiveAt, ratio } of rows) {
    const list = known.get(instrumentId) ?? [];
    known.set(instrumentId, [...list, { effectiveAt, ratio: new Decimal(ratio) }]);
  }
  return known;
}

/** 填的单价从那天起一直沿用，直到下一次修改。 */
async function saveManualPrice(
  tx: Transaction,
  entry: {
    instrumentId: number;
    instrument: InstrumentRef;
    day: string;
    takenAt: Date;
    price: Decimal;
  },
) {
  const value = {
    price: entry.price.toString(),
    currency: entry.instrument.currency,
    source: "manual",
    asOf: entry.takenAt,
  };
  await tx
    .insert(prices)
    .values({ ...value, instrumentId: entry.instrumentId, date: entry.day })
    .onConflictDoUpdate({
      target: [prices.instrumentId, prices.date],
      targetWhere: sql`not ${prices.isLatest}`,
      set: value,
    });
}

export interface ManualHolding {
  instrument: InstrumentRef;
  /** 只填了金额的资产没有数量。 */
  quantity?: Decimal;
  amount?: Decimal;
  price?: { value: Decimal; currency: string; day: string };
  /** 没有价格或汇率时为空。 */
  value?: Amounts;
}

/** 手动账户现在的持仓。 */
export async function listManualHoldings(db: Database, accountId: number) {
  return db.transaction(async (tx): Promise<ManualHolding[]> => {
    const head = await loadLatestHead(tx, accountId);
    if (!head || head.rows.length === 0) return [];
    const ids = head.rows.map((row) => row.instrumentId);
    const now = new Date();
    const today = toDay(now);
    const market = await MarketData.load(
      tx,
      ids,
      today,
      today,
      head.rows.map((row) => row.amountCurrency ?? null),
    );
    const refs = await tx.select().from(instruments).where(inArray(instruments.id, ids));
    const refOf = new Map(refs.map((ref) => [ref.id, ref]));
    return head.rows.map((row) => {
      const {
        kind,
        symbol,
        name,
        market: place,
        contractAddress,
        currency,
      } = refOf.get(row.instrumentId)!;
      const holding = {
        instrumentId: row.instrumentId,
        quantity: row.quantity ? new Decimal(row.quantity) : null,
        amount: row.amount ? new Decimal(row.amount) : null,
        amountCurrency: row.amountCurrency ?? null,
      };
      const quote = holding.quantity ? market.quote(row.instrumentId, today) : undefined;
      return {
        instrument: { kind, symbol, name, market: place, contractAddress, currency },
        quantity:
          holding.quantity === null
            ? undefined
            : market.quantityAt(row.instrumentId, holding.quantity, head.takenAt, now),
        amount: holding.amount ?? undefined,
        price: quote && { value: quote.price, currency: quote.currency, day: toDay(quote.asOf) },
        value: market.values(holding, head.takenAt, today),
      };
    });
  });
}
