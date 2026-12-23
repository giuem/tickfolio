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
        nitro({ plugins: ["src/server/startup.ts"] }),
        tanstackStart(),
        solid({ ssr: true }),
      ],
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
