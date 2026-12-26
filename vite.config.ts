import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/solid-start/plugin/vite";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite-plus";

const isTest = process.env.VITEST === "true";

export default defineConfig({
  fmt: { ignorePatterns: ["src/routeTree.gen.ts", "pnpm-lock.yaml", "drizzle/**"] },
  lint: {
    ignorePatterns: ["src/routeTree.gen.ts"],
    options: { typeAware: true, typeCheck: true },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@ui-sdk/**", "@tanstack/charts", "@tanstack/charts/**"],
              message: "请使用 src/ui 里的组件。",
            },
          ],
        },
      ],
    },
    overrides: [{ files: ["src/ui/**"], rules: { "no-restricted-imports": "off" } }],
  },
  resolve: { tsconfigPaths: true },
  plugins: isTest
    ? [solid({ ssr: true })]
    : [
        tailwindcss(),
        // 构建时把静态资源压好，浏览器支持时直接发压缩过的文件。
        nitro({
          plugins: ["src/server/startup.ts"],
          compressPublicAssets: true,
          // 它的依赖要求先加载 reflect-metadata，打包分块后顺序会乱，启动就报错。所以不打包，原样复制到产物里。
          traceDeps: ["@simplewebauthn/server"],
        }),
        tanstackStart(),
        solid({ ssr: true }),
      ],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // 同一个文件里同时跑的测试数。每个任务引擎占十几个数据库连接，再多会超过 Postgres 默认的 100 个。
    maxConcurrency: 2,
    // 任务引擎的测试要等 pg-boss 轮询，每次最多 1 秒。机器忙的时候加起来会超过默认的 5 秒。
    testTimeout: 15_000,
  },
});
