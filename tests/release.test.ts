/**
 * The version in package.json is releasable.
 *
 * `.github/workflows/release.yml` releases `v<version>` when a bump lands on
 * main, and refuses a version without its `## <version>` section in CHANGELOG.md. This
 * catches the missing section in the release pull request instead.
 */

import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, test } from "vite-plus/test"

const ROOT = join(import.meta.dirname, "..")
const read = (path: string) => readFileSync(join(ROOT, path), "utf8")
const { version } = JSON.parse(read("package.json")) as { version: string }
const CHANGELOG = read("CHANGELOG.md")

describe("the package version", () => {
  // Plain MAJOR.MINOR.PATCH: tags are `vX.Y.Z`, with no prerelease or build part.
  test("is a SemVer release version without leading zeroes", () => {
    expect(version).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  })

  test("has its section in CHANGELOG.md, unless it is the unreleased 0.0.0", () => {
    if (version === "0.0.0") return
    expect(CHANGELOG.split("\n")).toContain(`## ${version}`)
  })
})
