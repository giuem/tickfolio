# syntax=docker/dockerfile:1

# 产物是纯 JS，和 CPU 架构无关，所以只在构建机的架构上编译一次，不需要 QEMU。
FROM --platform=$BUILDPLATFORM ghcr.io/voidzero-dev/vite-plus:1.11.1 AS build
WORKDIR /app
COPY --chown=vp:vp package.json pnpm-lock.yaml pnpm-workspace.yaml .node-version ./
RUN vp install --frozen-lockfile
COPY --chown=vp:vp . .
RUN vp build

# Nitro 会把运行时依赖一起打包进 .output，不需要 node_modules。
FROM node:26.15.1-trixie-slim
WORKDIR /app
# 停止时最多等 30 秒，让正在跑的更新任务完成。
ENV NODE_ENV=production PORT=3000 SERVER_SHUTDOWN_TIMEOUT=30
COPY --from=build /app/.output ./.output
COPY drizzle ./drizzle
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=6s --start-period=10s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", ".output/server/index.mjs"]
