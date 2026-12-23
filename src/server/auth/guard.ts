import type { AuthState } from "./session";

const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

/** 每种状态只开放一个页面，其余全部拒绝。新增页面和接口不需要登记。 */
const openPage: Record<Exclude<AuthState, "signed_in">, string> = {
  setup_required: "/setup",
  signed_out: "/login",
};

/** 返回 undefined 表示放行。 */
export function checkAccess(
  { pathname, isPage }: { pathname: string; isPage: boolean },
  state: AuthState,
): Response | undefined {
  if (state === "signed_in") {
    return Object.values(openPage).includes(pathname) ? redirect("/") : undefined;
  }
  if (pathname === openPage[state]) return undefined;
  if (isPage) return redirect(openPage[state]);
  return new Response("需要登录", { status: 401 });
}
