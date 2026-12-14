/**
 * `scripts/pr-reviews.ts` against a stand-in `gh` on the PATH, which answers
 * the review-thread query a page at a time and records what it was asked.
 */

import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"

const SCRIPT = join(import.meta.dirname, "../scripts/pr-reviews.ts")

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "app-kit-pr-reviews-"))
  execFileSync("git", ["init", "-q"], { cwd: directory })
  execFileSync("git", ["remote", "add", "origin", "https://github.com/owner/repo.git"], {
    cwd: directory,
  })
  // 150 threads: a full page of 100, then the rest after the cursor `page-2`.
  writeFileSync(
    join(directory, "gh.mjs"),
    `import { appendFileSync } from "node:fs"
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(join(directory, "calls"))}, JSON.stringify(args) + "\\n")
const after = args.find((arg) => arg.startsWith("after="))
const [from, count] = after === undefined ? [0, 100] : [100, 50]
const nodes = Array.from({ length: count }, (_, index) => ({
  id: "T" + (from + index), isResolved: false, isOutdated: false, path: "a.ts", line: 1,
  comments: { nodes: [] },
}))
const pageInfo = after === undefined
  ? { hasNextPage: true, endCursor: "page-2" }
  : { hasNextPage: false, endCursor: "page-3" }
console.log(JSON.stringify({ data: { repository: { pullRequest: {
  number: 7, title: "t", url: "u", headRefName: "h", baseRefName: "b",
  reviewThreads: { pageInfo, nodes },
} } } }))
`,
  )
  writeFileSync(
    join(directory, "gh"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(directory, "gh.mjs")}" "$@"\n`,
  )
  chmodSync(join(directory, "gh"), 0o755)
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

describe("pr-reviews", () => {
  test("reads every review thread, a page at a time", () => {
    const child = spawnSync(process.execPath, [SCRIPT, "7", "--json"], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH ?? ""}` },
    })
    expect(child.status, child.stderr).toBe(0)
    const [report] = JSON.parse(child.stdout) as { threads: { id: string }[] }[]
    expect(report?.threads.map((thread) => thread.id)).toEqual(
      Array.from({ length: 150 }, (_, index) => `T${index}`),
    )
    const calls = readFileSync(join(directory, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[])
    expect(calls).toHaveLength(2)
    expect(calls[0]).not.toContainEqual(expect.stringMatching(/^after=/))
    expect(calls[1]).toContain("after=page-2")
  })
})
