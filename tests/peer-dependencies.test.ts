/**
 * The Vite+ an app must run is the one app-kit is checked with.
 *
 * The shared configuration sets options of the Vite+ in the catalog, so the
 * exact peer version apps are held to moves with it.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, test } from "vite-plus/test"
import { parse as parseYaml } from "yaml"

const ROOT = join(import.meta.dirname, "..")
const PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  peerDependencies: Record<string, string>
}
const WORKSPACE = parseYaml(readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8")) as {
  catalog: Record<string, string>
}

describe("the vite-plus peer dependency", () => {
  test("is the version in the catalog", () => {
    expect(PACKAGE.peerDependencies["vite-plus"]).toBe(WORKSPACE.catalog["vite-plus"])
  })
})
