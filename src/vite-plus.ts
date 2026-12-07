/**
 * The shared Vite+ configuration: the `fmt` and `lint` blocks every app's
 * `vite.config.ts` starts from.
 *
 *   import { fmt, lint } from "@axelekwall/app-kit/vite-plus"
 *
 *   export default defineConfig({
 *     fmt,
 *     lint: { ...lint, ignorePatterns: ["test/fixtures/**"] },
 *   })
 *
 * An app spreads a block to add to it. A key it sets replaces the shared one
 * whole, arrays included, so an app that adds `ignorePatterns` to `fmt` keeps
 * the shared pattern by spreading `fmt.ignorePatterns` too.
 */

import { lazyPlugins, type PluginOption } from "vite-plus"
import type { OxfmtConfig } from "vite-plus/fmt"
import type { OxlintConfig } from "vite-plus/lint"

/** Oxfmt: the style the Biome base had, so the apps' sources barely move. */
export const fmt: OxfmtConfig = {
  printWidth: 100,
  semi: false,
  sortImports: {},
  // Prose is wrapped by hand, and padded tables would rewrite every row on each edit.
  ignorePatterns: ["**/*.md"],
}

/** Oxlint, with type-aware rules and type checks, so `vp check` is the one static gate. */
export const lint: OxlintConfig = {
  jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
  rules: { "vite-plus/prefer-vite-plus-imports": "error" },
  options: { typeAware: true, typeCheck: true },
}

/** What Vite passes a config function. */
export interface WorkerConfigEnv {
  readonly command: "build" | "serve"
  readonly mode: string
}

/**
 * The Cloudflare Vite plugin, kept away from what must not run it.
 *
 *   export default defineConfig((env) => ({
 *     plugins: [react(), ...workerPlugins(env, () => [cloudflare()])],
 *   }))
 *
 * The plugin empties `.cloudflare/output` whenever a config resolves as a
 * build, and `vp check`, `vp lint`, `vp fmt` and editor tooling load
 * `vite.config.ts` that way, which would delete the build `deploy:check` and
 * `deploy:prebuilt` read. Vite+'s `lazyPlugins` skips the factory for those
 * loads, and runs it for every real dev server, build and preview. Vitest
 * (`test` mode) and the standalone Node build (`standalone` mode) get none.
 */
export function workerPlugins(env: WorkerConfigEnv, plugins: () => PluginOption[]): PluginOption[] {
  if (env.mode === "test" || env.mode === "standalone") return []
  return lazyPlugins(plugins) ?? []
}
