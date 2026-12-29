import { Link } from "@tanstack/solid-router";
import { For, Show } from "solid-js";
import { keepFilter } from "./account-filter";
import type { DisplaySettings } from "./display-cookie";
import { EyeIcon } from "./eye-icon";
import { Segmented } from "./segmented";
import { toggleTheme } from "./theme";

const pages = [
  { to: "/", label: "总览" },
  { to: "/holdings", label: "持仓" },
  { to: "/cash-flows", label: "出入金" },
  { to: "/income", label: "分红" },
  { to: "/sources", label: "数据源" },
  { to: "/settings", label: "设置" },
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
            class="order-last flex w-full gap-4 md:order-none md:w-auto md:flex-1"
          >
            <For each={pages}>
              {(page) => (
                <Link
                  to={page.to}
                  // 换页面时继续按同样的标签和账户筛选。
                  search={keepFilter}
                  activeOptions={{ exact: page.to === "/", includeSearch: false }}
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
              <EyeIcon hidden={props.settings.hidden} />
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
          <Show when={props.signedIn}>
            <form method="post" action="/logout" class="contents">
              <button type="submit" aria-label="退出登录" title="退出登录" class={iconButton}>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M9.5 20.5h-4a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2h4M16 16.5l4.5-4.5L16 7.5M20.5 12h-11" />
                </svg>
              </button>
            </form>
          </Show>
        </div>
      </div>
    </header>
  );
}
