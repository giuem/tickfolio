import { createFileRoute } from "@tanstack/solid-router";
import { loginChallenges } from "~/server/auth/login-challenges";
import { handlePasskeyLogin } from "~/server/auth/passkeys";
import { getDb } from "~/server/db/client";

export const Route = createFileRoute("/api/passkey/login")({
  server: {
    handlers: {
      POST: ({ request }) => handlePasskeyLogin(getDb(), loginChallenges, request),
    },
  },
});
