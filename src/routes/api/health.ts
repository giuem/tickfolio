import { createFileRoute } from "@tanstack/solid-router";
import { sql } from "drizzle-orm";
import { getDb } from "~/server/db/client";
import { checkHealth } from "~/server/health";

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async () => {
        const { status, body } = await checkHealth(async () => getDb().execute(sql`select 1`));
        return Response.json(body, { status });
      },
    },
  },
});
