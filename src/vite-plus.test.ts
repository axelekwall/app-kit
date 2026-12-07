import { describe, expect, test } from "vite-plus/test"

import { workerPlugins } from "./vite-plus.ts"

describe("workerPlugins", () => {
  const plugin = () => [{ name: "cloudflare" }]

  test("adds the plugins for dev and for builds", () => {
    for (const mode of ["development", "production", "staging"]) {
      expect(workerPlugins({ command: "serve", mode }, plugin)).toEqual(plugin())
      expect(workerPlugins({ command: "build", mode }, plugin)).toEqual(plugin())
    }
  })

  test("leaves them out of the tests and the standalone build", () => {
    expect(workerPlugins({ command: "serve", mode: "test" }, plugin)).toEqual([])
    expect(workerPlugins({ command: "build", mode: "standalone" }, plugin)).toEqual([])
  })
})
