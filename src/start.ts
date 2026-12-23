import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/solid-start";
import { checkAccess } from "./server/auth/guard";
import { getAuthState } from "./server/auth/session";
import { getDb } from "./server/db/client";

/** 作用于所有页面、接口和 server function，默认拒绝。 */
const requireLogin = createMiddleware().server(async ({ next, request, pathname, handlerType }) => {
  // 健康检查要在数据库不可用时也能响应，所以不查登录状态。
  if (pathname === "/api/health") return next();
  const isPage = handlerType === "router" && !pathname.startsWith("/api/");
  const denied = checkAccess({ pathname, isPage }, await getAuthState(getDb(), request));
  return denied ?? next();
});

const rejectCrossSite = createCsrfMiddleware({
  filter: ({ request, handlerType }) =>
    handlerType === "serverFn" || !["GET", "HEAD"].includes(request.method),
});

export const startInstance = createStart(() => ({
  requestMiddleware: [rejectCrossSite, requireLogin],
  serverFns: {
    // 会话在页面打开期间过期时，回到登录页。
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.status === 401) window.location.assign("/login");
      return response;
    },
  },
}));
