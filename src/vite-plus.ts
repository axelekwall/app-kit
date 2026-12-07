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

/** What Vite passes a config function: `vp dev` serves, `vp build` and every other tool build. */
export interface WorkerConfigEnv {
  readonly command: "build" | "serve"
  readonly mode: string
}

/**
 * The Cloudflare Vite plugin, only where it belongs: `vp dev` and `cf dev`
 * (serve), and the Worker build (`vp build`, in production mode).
 *
 *   export default defineConfig((env) => ({
 *     plugins: [react(), ...workerPlugins(env, () => [cloudflare()])],
 *   }))
 *
 * The plugin empties `.cloudflare/output` whenever a config resolves as a
 * build. `vp check`, Oxlint and Oxfmt load `vite.config.ts` that way too, in
 * development mode, so with the plugin always on they delete the build that
 * `deploy:check` and `deploy:prebuilt` read. Vitest serves in `test` mode and
 * gets no plugin, and neither does a build in any other mode, such as a
 * standalone Node build (`vp build --mode standalone`).
 */
export function workerPlugins<P>(env: WorkerConfigEnv, plugins: () => readonly P[]): P[] {
  const worker = env.mode === "production" || (env.command === "serve" && env.mode !== "test")
  return worker ? [...plugins()] : []
}
