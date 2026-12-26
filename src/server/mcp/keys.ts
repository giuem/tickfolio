import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { hashToken } from "../auth/session";
import type { Database } from "../db/client";
import { agentKeys } from "../db/schema";

/** 助手会连续调用很多次，不用每次都写数据库。 */
const USED_INTERVAL = 60_000;

/** 新建一个 key，token 是原文。数据库里只有哈希，以后不能再看。 */
export async function createKey(db: Database, name: string) {
  const token = `tf_${randomBytes(32).toString("base64url")}`;
  const [key] = await db
    .insert(agentKeys)
    .values({ name, tokenHash: hashToken(token) })
    .returning({ id: agentKeys.id, name: agentKeys.name });
  return { ...key!, token };
}

export const listKeys = (db: Database) =>
  db
    .select({
      id: agentKeys.id,
      name: agentKeys.name,
      createdAt: agentKeys.createdAt,
      lastUsedAt: agentKeys.lastUsedAt,
    })
    .from(agentKeys)
    .orderBy(asc(agentKeys.id));

export async function deleteKey(db: Database, id: number) {
  await db.delete(agentKeys).where(eq(agentKeys.id, id));
}

/** 请求有没有带上有效的 key，有的话记下使用时间。 */
export async function checkKey(db: Database, request: Request) {
  const token = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return false;
  const [key] = await db
    .select()
    .from(agentKeys)
    .where(eq(agentKeys.tokenHash, hashToken(token)));
  if (!key) return false;
  const now = new Date();
  if (now.getTime() - (key.lastUsedAt?.getTime() ?? 0) >= USED_INTERVAL) {
    await db.update(agentKeys).set({ lastUsedAt: now }).where(eq(agentKeys.id, key.id));
  }
  return true;
}
