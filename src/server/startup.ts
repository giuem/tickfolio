import { definePlugin } from "nitro";
import { getSyncDeps } from "./accounts/deps";
import { closeDb } from "./db/client";
import { migrateDatabase } from "./db/migrate";
import { parseEnv } from "./env";
import { JobEngine, replaceJobs } from "./jobs/engine";

/** 随服务启动。Nitro 会等它完成后才开始处理请求。 */
export default definePlugin(async (app) => {
  let engine: JobEngine;
  try {
    const { DATABASE_URL } = parseEnv(process.env);
    const deps = getSyncDeps();
    await migrateDatabase(deps.db);
    engine = await replaceJobs(async () => {
      const created = new JobEngine(DATABASE_URL, deps);
      await created.start();
      return created;
    });
  } catch (error) {
    console.error("启动失败，应用退出", error);
    process.exit(1);
  }
  app.hooks.hook("shutdown", ({ waitUntil }) => waitUntil(engine.stop()));
  app.hooks.hook("close", () => void closeDb());
});
