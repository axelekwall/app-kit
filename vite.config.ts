import { defineConfig, type ViteUserConfigExport } from "vite-plus"

// Annotated because tsconfig.json has isolatedDeclarations, which needs every export typed.
const config: ViteUserConfigExport = defineConfig({
  fmt: {
    printWidth: 100,
    semi: false,
    sortImports: {},
    // Prose is wrapped by hand, and padded tables would rewrite every row on each edit.
    ignorePatterns: ["**/*.md"],
  },
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  // The package as apps install it: Node does not strip types inside node_modules, so the
  // command and every export ship as JavaScript with declarations beside them.
  pack: {
    entry: { "cli/main": "src/cli/main.ts", sync: "src/cli/sync.ts" },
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
