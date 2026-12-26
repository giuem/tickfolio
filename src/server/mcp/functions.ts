import { createServerFn } from "@tanstack/solid-start";
import { getRequest } from "@tanstack/solid-start/server";
import { z } from "zod";
import { getDb } from "../db/client";
import { publicOrigin } from "../origin";
import { createKey, deleteKey, listKeys } from "./keys";

export const loadAgentAccess = createServerFn().handler(async () => ({
  now: new Date().toISOString(),
  url: `${publicOrigin(getRequest())}/api/mcp`,
  keys: (await listKeys(getDb())).map(({ createdAt, lastUsedAt, ...key }) => ({
    ...key,
    createdAt: createdAt.toISOString(),
    lastUsedAt: lastUsedAt?.toISOString(),
  })),
}));

export type AgentAccess = Awaited<ReturnType<typeof loadAgentAccess>>;
export type AgentKey = AgentAccess["keys"][number];

export const createAgentKey = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(1).max(50) }))
  .handler(({ data }) => createKey(getDb(), data.name));

export const removeAgentKey = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(({ data }) => deleteKey(getDb(), data.id));
