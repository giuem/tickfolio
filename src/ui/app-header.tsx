import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import { toggleTheme } from "./theme";

const pages = [
  { to: "/", label: "总览" },
  { to: "/holdings", label: "持仓" },
  { to: "/cash-flows", label: "出入金" },
  { to: "/sources", label: "数据源" },
] as const;

export function AppHeader(props: { showNav: boolean }) {
  return (
    <header class="border-b border-line">
      <div class="mx-auto flex max-w-[1180px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
        <span class="flex items-center gap-2 text-title font-semibold">
          <svg width="22" height="18" viewBox="0 0 22 18" aria-hidden="true">
            <path
              d="M2 12v6M6.5 9v9M11 11v7M15.5 5v13M20 0v18"
              stroke="currentColor"
              stroke-width="2"
            />
          </svg>
          Tickfolio
        </span>
        <Show when={props.showNav}>
          <nav
            aria-label="主导航"
            class="order-last flex w-full gap-4 sm:order-none sm:w-auto sm:flex-1"
          >
            <For each={pages}>
              {(page) => (
                <Link
                  to={page.to}
                  activeOptions={{ exact: page.to === "/" }}
                  class="border-b-2 border-transparent py-1.5 text-muted hover:text-text aria-[current=page]:border-text aria-[current=page]:font-semibold aria-[current=page]:text-text"
                >
                  {page.label}
                </Link>
              )}
            </For>
          </nav>
        </Show>
        <button
          type="button"
          aria-label="切换深浅色"
          class="ml-auto grid size-8 place-items-center rounded-control text-muted hover:bg-sunken hover:text-text"
          onClick={toggleTheme}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.8" />
            <path d="M12 3.5v17a8.5 8.5 0 0 0 0-17Z" fill="currentColor" />
          </svg>
        </button>
      </div>
    </header>
  );
}
