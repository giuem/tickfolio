import { HeadContent, Outlet, Scripts, createRootRoute, useLocation } from "@tanstack/solid-router";
import { HydrationScript } from "@solidjs/web";
import { Loading } from "solid-js";
import appCss from "~/styles/app.css?url";
import { AppHeader } from "~/ui/app-header";
import { themeScript } from "~/ui/theme";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charset: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Tickfolio" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  shellComponent: RootDocument,
  notFoundComponent: () => <p class="py-12 text-muted">没有这个页面。</p>,
});

function RootDocument() {
  const location = useLocation();
  return (
    <html lang="zh-CN">
      <head>
        <script innerHTML={themeScript} />
        <HydrationScript />
        <HeadContent />
      </head>
      <body>
        <AppHeader showNav={!["/login", "/setup"].includes(location().pathname)} />
        <main class="mx-auto max-w-[1180px] p-4 sm:p-6">
          <Loading>
            <Outlet />
          </Loading>
        </main>
        <Scripts />
      </body>
    </html>
  );
}
