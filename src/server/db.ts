import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { parseEnv } from "./env";

let db: NodePgDatabase | undefined;

export function getDb() {
  if (!db) {
    const pool = new Pool({
      connectionString: parseEnv(process.env).DATABASE_URL,
      connectionTimeoutMillis: 5_000,
    });
    // 空闲连接断开时 pg 会抛出 error 事件，不监听会让进程退出。
    pool.on("error", (error) => console.error("数据库连接断开", error.message));
    db = drizzle(pool);
  }
  return db;
}
