import { createFileRoute } from "@tanstack/solid-router";
import { getSyncDeps } from "~/server/accounts/deps";
import { finishOAuth } from "~/server/accounts/oauth";
import { getJobs } from "~/server/jobs/engine";

export const Route = createFileRoute("/oauth/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const result = await finishOAuth(getSyncDeps(), new URL(request.url).searchParams);
        // 取价格和计算收益需要几秒，不让用户等。
        if ("connected" in result) getJobs().settleInBackground(result.connected);
        const [[key, value]] = Object.entries(result) as [[string, string | number]];
        return new Response(null, {
          status: 303,
          headers: { location: `/sources?${key}=${value}`, "cache-control": "no-store" },
        });
      },
    },
  },
});
