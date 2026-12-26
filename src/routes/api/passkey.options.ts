import { createFileRoute } from "@tanstack/solid-router";
import { loginChallenges } from "~/server/auth/login-challenges";
import { handlePasskeyOptions } from "~/server/auth/passkeys";
import { getDb } from "~/server/db/client";

export const Route = createFileRoute("/api/passkey/options")({
  server: {
    handlers: {
      POST: ({ request }) => handlePasskeyOptions(getDb(), loginChallenges, request),
    },
  },
});
