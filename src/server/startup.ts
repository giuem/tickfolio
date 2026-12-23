import { definePlugin } from "nitro";
import { closeDb, getDb } from "./db/client";
import { migrateDatabase } from "./db/migrate";
import { parseEnv } from "./env";
import { JobEngine, setJobs } from "./jobs/engine";
import { getProvider } from "./providers/registry";

/** 随服务启动。Nitro 会等它完成后才开始处理请求。 */
export default definePlugin(async (app) => {
  let engine: JobEngine;
  try {
    const env = parseEnv(process.env);
    const db = getDb();
    await migrateDatabase(db);
    const deps = { db, key: env.CREDENTIALS_KEY, fetch, findProvider: getProvider };
    engine = new JobEngine(env.DATABASE_URL, deps);
    await engine.start();
    setJobs(engine);
  } catch (error) {
    console.error("启动失败，应用退出", error);
    process.exit(1);
  }
  app.hooks.hook("shutdown", ({ waitUntil }) => waitUntil(engine.stop()));
  app.hooks.hook("close", () => void closeDb());
});
