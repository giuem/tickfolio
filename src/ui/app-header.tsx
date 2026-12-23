import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import type { DisplaySettings } from "./display-cookie";
import { Segmented } from "./segmented";
import { toggleTheme } from "./theme";

const pages = [
  { to: "/", label: "总览" },
  { to: "/holdings", label: "持仓" },
  { to: "/cash-flows", label: "出入金" },
  { to: "/sources", label: "数据源" },
] as const;

const currencies = (["USD", "CNY", "HKD"] as const).map((value) => ({ value, label: value }));

const iconButton =
  "grid size-8 place-items-center rounded-control text-muted hover:bg-sunken hover:text-text";

export function AppHeader(props: {
  /** 登录前不显示导航、货币和隐藏金额。 */
  signedIn: boolean;
  settings: DisplaySettings;
  onSettingsChange: (settings: DisplaySettings) => void;
}) {
  return (
    <header class="border-b border-line">
      <div class="mx-auto flex max-w-[1180px] flex-wrap items-center gap-x-2 gap-y-2 px-4 py-3 sm:gap-x-6 sm:px-6">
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
        <Show when={props.signedIn}>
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
        <div class="ml-auto flex items-center sm:gap-2">
          <Show when={props.signedIn}>
            <Segmented
              label="货币单位"
              options={currencies}
              value={props.settings.currency}
              onChange={(currency) => props.onSettingsChange({ ...props.settings, currency })}
              compact
            />
            <button
              type="button"
              aria-label="隐藏金额"
              aria-pressed={props.settings.hidden ? "true" : "false"}
              title={props.settings.hidden ? "显示金额" : "隐藏金额"}
              class={iconButton}
              onClick={() =>
                props.onSettingsChange({ ...props.settings, hidden: !props.settings.hidden })
              }
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                aria-hidden="true"
              >
                <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
                <circle cx="12" cy="12" r="3" />
                <Show when={props.settings.hidden}>
                  <path d="M4 20 20 4" />
                </Show>
              </svg>
            </button>
          </Show>
          <button
            type="button"
            aria-label="切换深浅色"
            title="切换深浅色"
            class={iconButton}
            onClick={toggleTheme}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.8" />
              <path d="M12 3.5v17a8.5 8.5 0 0 0 0-17Z" fill="currentColor" />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
