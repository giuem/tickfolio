import type { AuthState } from "./session";

const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

type Open = { page: string; apis: string[] };

/** 每种状态只开放一个页面和它要用的接口，其余全部拒绝。新增页面和接口不需要登记。 */
const open: Record<Exclude<AuthState, "signed_in">, Open> = {
  setup_required: { page: "/setup", apis: [] },
  signed_out: { page: "/login", apis: ["/api/passkey/options", "/api/passkey/login"] },
};

/** 返回 undefined 表示放行。 */
export function checkAccess(
  { pathname, isPage }: { pathname: string; isPage: boolean },
  state: AuthState,
): Response | undefined {
  if (state === "signed_in") {
    return Object.values(open).some(({ page }) => page === pathname) ? redirect("/") : undefined;
  }
  const { page, apis } = open[state];
  if (pathname === page || apis.includes(pathname)) return undefined;
  if (isPage) return redirect(page);
  return new Response("需要登录", { status: 401 });
}
