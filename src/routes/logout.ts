import { createFileRoute } from "@tanstack/solid-router";
import { handleLogout } from "~/server/auth/handlers";
import { getDb } from "~/server/db/client";

export const Route = createFileRoute("/logout")({
  server: {
    handlers: { POST: ({ request }) => handleLogout(getDb(), request) },
  },
});
