import { describe, expect, test } from "vite-plus/test"

import { workerPlugins } from "./vite-plus.ts"

describe("workerPlugins", () => {
  const plugin = () => ["cloudflare"]

  test("adds the plugins for dev and for the production build", () => {
    expect(workerPlugins({ command: "serve", mode: "development" }, plugin)).toEqual(["cloudflare"])
    expect(workerPlugins({ command: "build", mode: "production" }, plugin)).toEqual(["cloudflare"])
  })

  test("leaves them out of the tools, the tests and other builds", () => {
    expect(workerPlugins({ command: "build", mode: "development" }, plugin)).toEqual([])
    expect(workerPlugins({ command: "serve", mode: "test" }, plugin)).toEqual([])
    expect(workerPlugins({ command: "build", mode: "standalone" }, plugin)).toEqual([])
  })
})
