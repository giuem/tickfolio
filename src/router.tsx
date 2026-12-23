import { createRouter } from "@tanstack/solid-router";
import { routeTree } from "./routeTree.gen";
import { ErrorPage } from "./ui/error-page";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultErrorComponent: ErrorPage,
  });
}

declare module "@tanstack/solid-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
