import { createFileRoute } from "@tanstack/solid-router";
import { getSyncDeps } from "~/server/accounts/deps";
import { getJobs } from "~/server/jobs/engine";
import { handleMcp } from "~/server/mcp/server";

export const Route = createFileRoute("/api/mcp")({
  server: {
    handlers: {
      ANY: ({ request }) => handleMcp({ ...getSyncDeps(), jobs: getJobs() }, request),
    },
  },
});
