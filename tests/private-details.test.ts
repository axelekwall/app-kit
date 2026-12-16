/**
 * No tracked file names a private repository or holds a home path (D37).
 *
 * The repository is public; the private apps are "the first app" and "the
 * second app" in its text. Their names are listed here only as SHA-256 hashes
 * of the lower-cased name, so this file does not spell them. A hash of a short
 * word hides it from a reader, not from someone who guesses it: the point is
 * that the guard itself is not a leak.
 *
 * Every tracked text file is split into lower-cased runs of letters and
 * digits, and each run's hash is compared with the list, so a possessive, a
 * capitalised form or a key prefix such as `<name>_` is caught too.
 */

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, test } from "vite-plus/test"

const ROOT = join(import.meta.dirname, "..")

/** SHA-256 of each private repository's name, lower-cased. Add a name here. */
const PRIVATE_NAMES = new Set([
  "74510c93b01f4112f003057f5e20b40403b1a0486a5cac6ad0d90753df7b6509",
  "ad90a0a7092dfdff9837e55b92972b1dfa4995c49643fc522b548202b86fd9e3",
])

/**
 * Tracked files left out of the scan, each with its reason. Keep this empty
 * where possible: an entry is a known leak, not an allowed one.
 */
const NOT_YET_CLEAN = new Map([
  ["src/cli/sync.test.ts", "its fixtures still use an app's name; renamed in their own change"],
])

/** A home folder on Linux or macOS, with a user name after it. */
const HOME_PATH = /\/(?:home|Users)\/[\w.-]+\//

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

/** The problems in one file's text: each private name's line, and each home path's. */
function privateDetailsIn(text: string, names: ReadonlySet<string>): string[] {
  const problems: string[] = []
  text.split("\n").forEach((line, index) => {
    const words = new Set(line.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    if ([...words].some((word) => names.has(sha256(word)))) {
      problems.push(`line ${index + 1}: a private repository's name`)
    }
    if (HOME_PATH.test(line)) problems.push(`line ${index + 1}: a home path`)
  })
  return problems
}

describe("privateDetailsIn", () => {
  const name = "exampleprivate"
  const names = new Set([sha256(name)])

  test("finds a listed name in any case and inside other words' punctuation", () => {
    expect(privateDetailsIn(`From ${name}'s copy.`, names)).toEqual([
      "line 1: a private repository's name",
    ])
    expect(privateDetailsIn(`one\n\`${name.toUpperCase()}_key\``, names)).toEqual([
      "line 2: a private repository's name",
    ])
  })

  test("finds a home path on Linux and macOS", () => {
    for (const home of ["home", "Users"]) {
      expect(privateDetailsIn(`cd /${home}/someone/dev`, names)).toEqual(["line 1: a home path"])
    }
  })

  test("passes text with neither", () => {
    expect(privateDetailsIn("The first app's copy, in ~/.cache or /usr/local/bin.", names)).toEqual(
      [],
    )
  })
})

describe("the tracked files", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)

  test("hold no private repository's name and no home path", () => {
    const found: string[] = []
    for (const path of tracked) {
      if (NOT_YET_CLEAN.has(path)) continue
      const text = readFileSync(join(ROOT, path), "utf8")
      if (text.includes("\0")) continue
      for (const problem of privateDetailsIn(text, PRIVATE_NAMES)) found.push(`${path}, ${problem}`)
    }
    expect(found).toEqual([])
  })

  test("leave out only files that still need it", () => {
    for (const path of NOT_YET_CLEAN.keys()) {
      expect(tracked).toContain(path)
      expect(privateDetailsIn(readFileSync(join(ROOT, path), "utf8"), PRIVATE_NAMES)).not.toEqual(
        [],
      )
    }
  })
})
