import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { Client } from "pg";
import { onTestFinished } from "vite-plus/test";
import { createDb } from "./client";
import { migrateDatabase } from "./migrate";

const serverUrl =
  process.env.TEST_DATABASE_URL ?? "postgres://tickfolio:tickfolio@127.0.0.1:5432/tickfolio";

function urlOf(database: string) {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  return url.href;
}

/** 登记测试结束后的清理。 */
export type Cleanup = (fn: () => Promise<void>) => void;

async function admin<T>(run: (client: Client) => Promise<T>) {
  // 没有启动时会马上被拒绝。同时跑几组测试时数据库很忙，连接可能要等几秒，所以超时留长一些。
  const client = new Client({ connectionString: serverUrl, connectionTimeoutMillis: 10_000 });
  try {
    await client.connect();
  } catch (error) {
    throw new Error("测试需要 Postgres，先运行 vpr db", { cause: error });
  }
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function createDatabase(onTestFinished: Cleanup, template?: string) {
  const name = `test_${randomUUID().replaceAll("-", "")}`;
  await admin((client) =>
    client.query(`create database ${name}${template ? ` template ${template}` : ""}`),
  );
  const url = urlOf(name);
  const { db, pool } = createDb(url);
  onTestFinished(async () => {
    await pool.end();
    await admin((client) => client.query(`drop database ${name} with (force)`));
  });
  return { db, url };
}

/**
 * 迁移好的模板库，名字里带迁移文件的哈希，迁移变了就会另建一个。
 * 多个测试进程同时需要时只建一次，中途失败留下的半成品下次会重建。
 */
async function prepareTemplate() {
  const hash = createHash("sha256");
  for (const file of (await readdir("drizzle", { recursive: true })).sort()) {
    if (/\.(sql|json)$/.test(file)) hash.update(file).update(await readFile(`drizzle/${file}`));
  }
  const name = `test_template_${hash.digest("hex").slice(0, 16)}`;
  await admin(async (client) => {
    // 连接断开时锁自动释放。
    await client.query("select pg_advisory_lock(hashtext($1))", [name]);
    const existing = await client.query("select from pg_database where datname = $1", [name]);
    if (existing.rowCount) return;
    const draft = `${name}_draft`;
    await client.query(`drop database if exists ${draft} with (force)`);
    await client.query(`create database ${draft}`);
    const { db, pool } = createDb(urlOf(draft));
    try {
      await migrateDatabase(db);
    } finally {
      await pool.end();
    }
    await client.query(`alter database ${draft} rename to ${name}`);
  });
  return name;
}

let template: Promise<string> | undefined;

/** 新建一个空库，测试结束后删除。每个测试用自己的库，所以可以并行。 */
export function createEmptyDb() {
  return createDatabase(onTestFinished);
}

/**
 * 新建一个迁移好的库。从模板复制，比每次都跑一遍迁移快。
 * 并发的测试（test.concurrent）要传入自己的 onTestFinished，全局的那个分不清是哪个测试。
 */
export async function createTestDatabase(cleanup: Cleanup = onTestFinished) {
  template ??= prepareTemplate();
  return createDatabase(cleanup, await template);
}

export async function createTestDb() {
  return (await createTestDatabase()).db;
}
