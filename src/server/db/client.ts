import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { parseEnv } from "../env";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

export function createDb(connectionString: string) {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 5_000,
    // 页面代码和启动插件会打包成两份模块，各有一个连接池。空闲连接不应该拖住进程退出。
    allowExitOnIdle: true,
  });
  // 空闲连接断开时 pg 会抛出 error 事件，不监听会让进程退出。
  pool.on("error", (error) => console.error("数据库连接断开", error.message));
  const db: Database = drizzle(pool, { schema, casing: "snake_case" });
  return { db, pool };
}

let shared: ReturnType<typeof createDb> | undefined;

export function getDb() {
  shared ??= createDb(parseEnv(process.env).DATABASE_URL);
  return shared.db;
}

export async function closeDb() {
  const closing = shared;
  shared = undefined;
  await closing?.pool.end();
}
