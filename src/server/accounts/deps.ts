import { getDb } from "../db/client";
import { parseEnv } from "../env";
import { getProvider } from "../providers/registry";
import type { SyncDeps } from "./sync";

export function getSyncDeps(): SyncDeps {
  const { CREDENTIALS_KEY } = parseEnv(process.env);
  return { db: getDb(), key: CREDENTIALS_KEY, fetch, findProvider: getProvider };
}
