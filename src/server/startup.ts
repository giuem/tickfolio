import { definePlugin } from "nitro";
import { closeDb, getDb } from "./db/client";
import { migrateDatabase } from "./db/migrate";

/** 随服务启动。Nitro 会等它完成后才开始处理请求。 */
export default definePlugin(async (app) => {
  try {
    await migrateDatabase(getDb());
  } catch (error) {
    console.error("数据库迁移失败，应用退出", error);
    process.exit(1);
  }
  app.hooks.hook("close", () => void closeDb());
});
