import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Database } from "./client";

/** 迁移文件在仓库根目录的 drizzle/，镜像里也放在工作目录下。 */
export async function migrateDatabase(db: Database) {
  await migrate(db, { migrationsFolder: "drizzle" });
}
