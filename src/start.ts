import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/solid-start";
import { checkAccess } from "./server/auth/guard";
import { getAuthState } from "./server/auth/session";
import { getDb } from "./server/db/client";

/**
 * AI 助手用请求头里的 key 访问，由 handleMcp 检查，登录的 Cookie 在这里没有用。
 * 浏览器不会自己带上 key，所以不怕跨站请求，而且 MCP 客户端不发 Origin。
 */
const isMcp = (pathname: string) => pathname === "/api/mcp";

/** 作用于所有页面、接口和 server function，默认拒绝。 */
const requireLogin = createMiddleware().server(async ({ next, request, pathname, handlerType }) => {
  // 健康检查要在数据库不可用时也能响应，所以不查登录状态。
  if (pathname === "/api/health" || isMcp(pathname)) return next();
  const isPage = handlerType === "router" && !pathname.startsWith("/api/");
  const denied = checkAccess({ pathname, isPage }, await getAuthState(getDb(), request));
  return denied ?? next();
});

const rejectCrossSite = createCsrfMiddleware({
  filter: ({ request, pathname, handlerType }) =>
    handlerType === "serverFn" || (!["GET", "HEAD"].includes(request.method) && !isMcp(pathname)),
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
