import { spawnSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"

const MAIN = join(import.meta.dirname, "main.ts")
const BLOCK = "<!-- template:agent-workflow begin -->\n<!-- template:agent-workflow end -->\n"

let app: string

/** The command as an app runs it: the source on the Node that runs the tests. */
function appKit(...args: string[]) {
  const child = spawnSync(process.execPath, [MAIN, ...args], { cwd: app, encoding: "utf8" })
  return { code: child.status, stdout: child.stdout, stderr: child.stderr }
}

beforeEach(async () => {
  app = await mkdtemp(join(tmpdir(), "app-kit-main-"))
  await writeFile(join(app, "app-kit.json"), "{}")
  await writeFile(join(app, "AGENTS.md"), BLOCK)
  await writeFile(join(app, "CLAUDE.md"), BLOCK)
})

afterEach(async () => {
  await rm(app, { recursive: true, force: true })
})

describe("the app-kit command", () => {
  test("check names what is out of step and exits 1; sync fixes it", async () => {
    const before = appKit("check")
    expect(before.code).toBe(1)
    expect(before.stderr).toContain("  scripts/pr-reviews.ts: missing")

    expect(appKit("sync").code).toBe(0)
    const after = appKit("check")
    expect(after.code).toBe(0)
    expect(after.stdout).toBe("In step with app-kit.\n")
  })

  test("a refusal is a message and exit 1, not a crash", async () => {
    await rm(join(app, "app-kit.json"))
    const result = appKit("sync")
    expect(result.code).toBe(1)
    expect(result.stderr.startsWith("app-kit sync: app-kit.json is missing.")).toBe(true)
    // One line: no stack trace.
    expect(result.stderr.trimEnd().split("\n")).toHaveLength(1)
  })

  test("an unknown command prints the usage and exits 2", async () => {
    const result = appKit("update")
    expect(result.code).toBe(2)
    expect(result.stderr).toBe(
      "Usage: app-kit <sync|check>\n       app-kit check-migrations [--dir <folder>] [--base <ref>] [--squash] [--rows <file>]\n       app-kit check-foreign-keys <database-id>\n       app-kit d1-data push <file> <database-id> | app-kit d1-data pull <database-id> <file>\n",
    )
  })
})
