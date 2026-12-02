import { defineConfig } from "vite-plus"

export default defineConfig({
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
  test: {
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
  },
})
