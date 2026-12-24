import { readFile } from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { expect, test } from "vite-plus/test";
import type { Database } from "./client";
import { migrateDatabase } from "./migrate";
import {
  accounts,
  accountTags,
  cashFlows,
  contributions,
  dailyValues,
  instruments,
  positions,
  snapshots,
  tags,
} from "./schema";
import { createEmptyDb, createTestDb } from "./testing";

async function insertAccount(db: Database) {
  const [account] = await db
    .insert(accounts)
    .values({ providerId: "manual", name: "测试账户" })
    .returning();
  return account!;
}

async function insertInstrument(db: Database, symbol = "BTC") {
  const [instrument] = await db
    .insert(instruments)
    .values({ kind: "crypto", symbol, name: symbol, currency: "USD" })
    .returning();
  return instrument!;
}

/** 约束名在 cause 上，drizzle 会把原始错误包一层。 */
const violates = (constraint: string) => ({
  cause: expect.objectContaining({ constraint }) as unknown,
});

test("空库迁移后表结构齐全，重复迁移不报错", async () => {
  const { db } = await createEmptyDb();
  await migrateDatabase(db);
  await migrateDatabase(db);
  const { rows } = await db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`,
  );
  expect(rows.map((row) => row.table_name)).toEqual(
    expect.arrayContaining([
      "accounts",
      "cash_flows",
      "daily_values",
      "fx_rates",
      "instruments",
      "positions",
      "prices",
      "snapshots",
    ]),
  );
});

test("同一账户的平台流水号只能出现一次，不同账户互不影响", async () => {
  const db = await createTestDb();
  const [first, second, usd] = [
    await insertAccount(db),
    await insertAccount(db),
    await insertInstrument(db),
  ];
  const flow = {
    date: "2026-12-24",
    amount: "100",
    instrumentId: usd.id,
    source: "platform" as const,
    externalId: "deposit-1",
    occurredAt: new Date(),
  };
  await db.insert(cashFlows).values({ ...flow, accountId: first.id });
  await db.insert(cashFlows).values({ ...flow, accountId: second.id });
  await expect(db.insert(cashFlows).values({ ...flow, accountId: first.id })).rejects.toMatchObject(
    violates("cash_flows_external_id"),
  );
});

test("投入可以算在标签或账户上，也可以都不填，但不能都填", async () => {
  const db = await createTestDb();
  const account = await insertAccount(db);
  const [tag] = await db.insert(tags).values({ name: "加密货币" }).returning();
  const row = { date: "2026-12-24", amount: "100", currency: "CNY" };
  const both = { tagId: tag!.id, accountId: account.id };
  await expect(db.insert(contributions).values({ ...row, ...both })).rejects.toMatchObject(
    violates("contributions_has_one_target"),
  );
  for (const target of [{}, { tagId: tag!.id }, { accountId: account.id }]) {
    await db.insert(contributions).values({ ...row, ...target });
  }
});

test("标签颜色只能是预设的序号，或者 #rrggbb", async () => {
  const db = await createTestDb();
  await db.insert(tags).values([{ name: "预设" }, { name: "自定义", color: "#e0663d" }]);
  for (const color of ["0", "8", "red", "#E0663D", "#e0663d80"]) {
    await expect(db.insert(tags).values({ name: color, color })).rejects.toMatchObject(
      violates("tags_color_is_valid"),
    );
  }
});

test("迁移时去掉多余的上级标签，其他的不动", async () => {
  const db = await createTestDb();
  const [first, second] = [await insertAccount(db), await insertAccount(db)];
  const names = ["a", "a/b", "a/b/c", "ab", "a_", "a_/b"];
  const rows = await db
    .insert(tags)
    .values(names.map((name) => ({ name })))
    .returning();
  const tagged = (accountId: number, ...chosen: string[]) =>
    rows.filter(({ name }) => chosen.includes(name)).map(({ id }) => ({ accountId, tagId: id }));
  await db
    .insert(accountTags)
    .values([
      ...tagged(first.id, "a", "a/b", "a/b/c", "ab"),
      ...tagged(second.id, "a", "ab", "a_"),
    ]);
  await db.execute(sql.raw(await readFile("drizzle/0015_drop_covered_account_tags.sql", "utf8")));
  const left = await db.select().from(accountTags);
  const expected = [...tagged(first.id, "a/b/c", "ab"), ...tagged(second.id, "a", "ab", "a_")];
  expect(left).toHaveLength(expected.length);
  expect(left).toEqual(expect.arrayContaining(expected));
});

test("持仓可以只有金额，但不能数量和金额都没有", async () => {
  const db = await createTestDb();
  const account = await insertAccount(db);
  const instrument = await insertInstrument(db);
  const [snapshot] = await db
    .insert(snapshots)
    .values({ accountId: account.id, takenAt: new Date(), source: "manual" })
    .returning();
  const position = { snapshotId: snapshot!.id, instrumentId: instrument.id };
  await expect(db.insert(positions).values(position)).rejects.toMatchObject(
    violates("positions_has_value"),
  );
  await expect(db.insert(positions).values({ ...position, amount: "1" })).rejects.toMatchObject(
    violates("positions_amount_has_currency"),
  );
  await db.insert(positions).values({ ...position, amount: "5000", amountCurrency: "CNY" });
  expect(await db.select().from(positions)).toMatchObject([{ quantity: null, amount: "5000" }]);
});

test("数量原样保存，不丢精度", async () => {
  const db = await createTestDb();
  const account = await insertAccount(db);
  const instrument = await insertInstrument(db, "SHIB");
  const [snapshot] = await db
    .insert(snapshots)
    .values({ accountId: account.id, takenAt: new Date(), source: "sync" })
    .returning();
  const quantity = "123456789012345678901.123456789012345678";
  await db
    .insert(positions)
    .values({ snapshotId: snapshot!.id, instrumentId: instrument.id, quantity });
  expect((await db.select().from(positions))[0]!.quantity).toBe(quantity);
});

test("没有合约地址的同名资产视为同一个", async () => {
  const db = await createTestDb();
  await insertInstrument(db, "ETH");
  await expect(insertInstrument(db, "ETH")).rejects.toMatchObject(violates("instruments_identity"));
});

test("账户层面的差额每天每种货币只有一行", async () => {
  const db = await createTestDb();
  const account = await insertAccount(db);
  const row = {
    accountId: account.id,
    date: "2026-12-24",
    currency: "USD" as const,
    value: "0",
    netFlow: "0",
    gain: "0",
  };
  await db.insert(dailyValues).values(row);
  await expect(db.insert(dailyValues).values(row)).rejects.toMatchObject(
    violates("daily_values_identity"),
  );
});

test("删除账户时一并删除快照和持仓，保留资产", async () => {
  const db = await createTestDb();
  const account = await insertAccount(db);
  const instrument = await insertInstrument(db);
  const [snapshot] = await db
    .insert(snapshots)
    .values({ accountId: account.id, takenAt: new Date(), source: "sync" })
    .returning();
  await db
    .insert(positions)
    .values({ snapshotId: snapshot!.id, instrumentId: instrument.id, quantity: "1" });
  await db.delete(accounts).where(eq(accounts.id, account.id));
  expect(await db.select().from(snapshots)).toEqual([]);
  expect(await db.select().from(positions)).toEqual([]);
  expect(await db.select().from(instruments)).toHaveLength(1);
});
