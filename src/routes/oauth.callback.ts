import { createFileRoute } from "@tanstack/solid-router";
import { getSyncDeps } from "~/server/accounts/deps";
import { finishOAuth } from "~/server/accounts/oauth";
import { getJobs } from "~/server/jobs/engine";

export const Route = createFileRoute("/oauth/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const startedAt = new Date();
        const result = await finishOAuth(getSyncDeps(), new URL(request.url).searchParams);
        if ("connected" in result) {
          // 取价格和计算收益需要几秒，不让用户等。
          getJobs()
            .settleAccount(result.connected, startedAt)
            .catch((error: unknown) => console.error("计算收益失败", error));
        }
        const [[key, value]] = Object.entries(result) as [[string, string | number]];
        return new Response(null, {
          status: 303,
          headers: { location: `/sources?${key}=${value}`, "cache-control": "no-store" },
        });
      },
    },
  },
});
