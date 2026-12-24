import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  useLocation,
  useRouter,
} from "@tanstack/solid-router";
import { createIsomorphicFn } from "@tanstack/solid-start";
import { HydrationScript, type JSX } from "@solidjs/web";
import { Loading, createSignal } from "solid-js";
import { currentDisplay } from "~/server/display";
import appCss from "~/styles/app.css?url";
import { AppHeader } from "~/ui/app-header";
import { DisplayContext } from "~/ui/display";
import { type DisplaySettings, parseDisplay, serializeDisplay } from "~/ui/display-cookie";
import favicon from "~/ui/favicon.svg?url&no-inline";
import { themeScript } from "~/ui/theme";

const readDisplay = createIsomorphicFn()
  .server(() => currentDisplay())
  .client(() => parseDisplay(document.cookie));

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charset: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Tickfolio" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: favicon },
    ],
  }),
  loader: () => readDisplay(),
  staleTime: Number.POSITIVE_INFINITY,
  shellComponent: RootDocument,
  component: Root,
  notFoundComponent: () => <p class="py-12 text-muted">没有这个页面。</p>,
});

function RootDocument(props: { children: JSX.Element }) {
  return (
    <html lang="zh-CN">
      <head>
        <script innerHTML={themeScript} />
        <HydrationScript />
        <HeadContent />
      </head>
      <body>
        {props.children}
        <Scripts />
      </body>
    </html>
  );
}

function Root() {
  const saved = Route.useLoaderData();
  const location = useLocation();
  const router = useRouter();
  const [settings, setSettings] = createSignal<DisplaySettings>(() => saved());

  const change = (next: DisplaySettings) => {
    setSettings(next);
    document.cookie = serializeDisplay(next);
    // 金额由服务端按货币算好，所以要重新取。
    void router.invalidate();
  };

  return (
    <DisplayContext
      value={{ currency: () => settings().currency, hidden: () => settings().hidden }}
    >
      <AppHeader
        signedIn={!["/login", "/setup"].includes(location().pathname)}
        settings={settings()}
        onSettingsChange={change}
      />
      <main class="mx-auto max-w-[1180px] p-4 sm:p-6">
        <Loading>
          <Outlet />
        </Loading>
      </main>
    </DisplayContext>
  );
}
