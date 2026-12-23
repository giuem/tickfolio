import type { Transaction } from "../accounts/snapshots";
import type { Database } from "../db/client";

/** 一个页面的几条查询看到同一时刻的数据，中途有账户重算完也不会让合计对不上。 */
export const readConsistently = <T>(db: Database, read: (tx: Transaction) => Promise<T>) =>
  db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });
