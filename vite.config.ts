import { cloudflareTest } from "@cloudflare/vitest-plugin"
import { defineConfig, type ViteUserConfigExport } from "vite-plus"

import { fmt, lint } from "./src/vite-plus.ts"

// Annotated because tsconfig.json has isolatedDeclarations, which needs every export typed.
const config: ViteUserConfigExport = defineConfig({
  fmt,
  lint,
  // The package as apps install it: Node does not strip types inside node_modules, so the
  // command and every export ship as JavaScript with declarations beside them.
  pack: {
    entry: {
      "cli/main": "src/cli/main.ts",
      sync: "src/cli/sync.ts",
      "vite-plus": "src/vite-plus.ts",
      sqlite: "src/sqlite/index.ts",
      "sqlite/node": "src/sqlite/node/index.ts",
      "sqlite/d1": "src/sqlite/d1/index.ts",
      "sqlite/testing": "src/sqlite/testing/index.ts",
      testing: "src/testing/index.ts",
    },
    platform: "node",
    format: "esm",
    dts: true,
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "tests/*.test.ts"],
        },
        // app-kit's own tests import the package by name; this resolves it to the source, so
        // they never run against a stale build. Setting conditions replaces Vite's defaults for
        // the server, so they are listed after it.
        ssr: {
          resolve: { conditions: ["app-kit-source", "module", "node", "development|production"] },
        },
      },
      {
        // The database contract on workerd, against a local D1 database. No Worker and no
        // cloudflare.config.ts: the binding is declared here.
        extends: true,
        plugins: [
          cloudflareTest({
            miniflare: { compatibilityDate: "2026-11-10", d1Databases: ["DB"] },
          }),
        ],
        test: {
          name: "workerd",
          include: ["tests/workerd/*.test.ts"],
        },
        ssr: {
          resolve: { conditions: ["app-kit-source", "module", "node", "development|production"] },
        },
      },
      {
        // The built package installed into a fixture app. Run after `vp run build`.
        extends: true,
        test: {
          name: "consumer",
          include: ["tests/consumer/*.test.ts"],
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
})

export default config
