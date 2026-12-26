import { Link, Outlet, createFileRoute } from "@tanstack/solid-router";
import { For } from "solid-js";
import { z } from "zod";
import { filterSearch, keepFilter } from "~/ui/account-filter";

export const Route = createFileRoute("/settings")({
  // 设置不筛选，保留它是为了回到其他页面时继续按同样的标签和账户筛选。
  validateSearch: z.object(filterSearch),
  component: SettingsLayout,
});

const tabs = [
  { to: "/settings", label: "API key" },
  { to: "/settings/agents", label: "AI 助手" },
  { to: "/settings/jobs", label: "后台任务" },
  { to: "/settings/password", label: "密码" },
] as const;

function SettingsLayout() {
  return (
    <>
      <h1 class="text-title font-semibold">设置</h1>
      <nav aria-label="设置" class="mt-2 mb-6 flex gap-4 border-b border-line">
        <For each={tabs}>
          {(tab) => (
            <Link
              to={tab.to}
              search={keepFilter}
              activeOptions={{ exact: tab.to === "/settings" }}
              class="-mb-px border-b-2 border-transparent py-1.5 text-muted hover:text-text aria-[current=page]:border-text aria-[current=page]:font-semibold aria-[current=page]:text-text"
            >
              {tab.label}
            </Link>
          )}
        </For>
      </nav>
      <Outlet />
    </>
  );
}
