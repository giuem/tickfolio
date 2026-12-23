import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { onTestFinished } from "vite-plus/test";
import { createDb } from "./client";
import { migrateDatabase } from "./migrate";

const serverUrl =
  process.env.TEST_DATABASE_URL ?? "postgres://tickfolio:tickfolio@127.0.0.1:5432/tickfolio";

async function admin(statement: string) {
  const client = new Client({ connectionString: serverUrl, connectionTimeoutMillis: 3_000 });
  try {
    await client.connect();
  } catch (error) {
    throw new Error("测试需要 Postgres，先运行 vpr db", { cause: error });
  }
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** 新建一个空库，测试结束后删除。每个测试用自己的库，所以可以并行。 */
export async function createEmptyDb() {
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  await admin(`create database ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const { db, pool } = createDb(url.href);
  onTestFinished(async () => {
    await pool.end();
    await admin(`drop database ${name} with (force)`);
  });
  return { db, url: url.href };
}

export async function createTestDatabase() {
  const database = await createEmptyDb();
  await migrateDatabase(database.db);
  return database;
}

export async function createTestDb() {
  return (await createTestDatabase()).db;
}
