/**
 * No tracked file names a private repository or holds a home path (D37).
 *
 * The repository is public; the private apps are "the first app" and "the
 * second app" in its text. Their names are listed here only as SHA-256 hashes
 * of the lower-cased name, so this file does not spell them. A hash of a short
 * word hides it from a reader, not from someone who guesses it: the point is
 * that the guard itself is not a leak.
 *
 * Every tracked path, and each tracked text file as staged and as in the
 * working tree, is split into lower-cased runs of letters and digits, and each
 * run's hash is compared with the list, so a possessive, a capitalised form or
 * a key prefix such as `<name>_` is caught too.
 */

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, test } from "vite-plus/test"

const ROOT = join(import.meta.dirname, "..")

/** SHA-256 of each private repository's name, lower-cased. Add a name here. */
const PRIVATE_NAMES = new Set([
  "74510c93b01f4112f003057f5e20b40403b1a0486a5cac6ad0d90753df7b6509",
  "ad90a0a7092dfdff9837e55b92972b1dfa4995c49643fc522b548202b86fd9e3",
])

/**
 * Known leaks not fixed yet: per file, the SHA-256 of each line (trimmed) that
 * may still hold a private name, with how many times it occurs, and the reason.
 * Any other line with a name fails, and so does a different number of a listed
 * line, so a new copy is caught and a fixed file must leave this list. Home
 * paths are never excused.
 */
const KNOWN_LEAKS = new Map([
  [
    "src/cli/sync.test.ts",
    {
      reason: "fixture app names, renamed in their own change",
      lines: new Map([
        ["aa3e3e6544bb03a8456f125512d6666da64f0df58d531e00562594d50715d88d", 1],
        ["f44cb2f92198e52b83aa786fa1d42ced2520aefb33923fcdf018dd3fbbf5c151", 1],
        ["5ae7fd99ad79b7d28e70c579624af56102b663d06566e0b19664252eedb87e82", 2],
        ["d7920f9a8cd5c250c1fea502e7d0d802ba303054a2a8a3dd7bb4617bfc096a27", 1],
        ["09417bde9bd57f22f90ef908d039cf6710dd63a213bd7057ea8c6ee8248c1704", 1],
      ]),
    },
  ],
])

/** A home folder on Linux or macOS, with a user name after it. */
const HOME_PATH = /\/(?:home|Users)\/[\w.-]+/

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

const hasName = (text: string, names: ReadonlySet<string>) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).some((word) => names.has(sha256(word)))

interface Problem {
  line: number
  kind: "name" | "home path"
  /** SHA-256 of the line, trimmed, to match it against `KNOWN_LEAKS`. */
  hash: string
}

/** The lines of one file's text that hold a private name or a home path. */
function privateDetailsIn(text: string, names: ReadonlySet<string>): Problem[] {
  const problems: Problem[] = []
  text.split("\n").forEach((line, index) => {
    const hash = sha256(line.trim())
    if (hasName(line, names)) problems.push({ line: index + 1, kind: "name", hash })
    if (HOME_PATH.test(line)) problems.push({ line: index + 1, kind: "home path", hash })
  })
  return problems
}

/**
 * Each tracked path's staged text, read in one `git cat-file` call. A
 * submodule (a gitlink) has no text here: only its path is checked.
 */
function stagedTexts(): Map<string, string> {
  const entries = execFileSync("git", ["ls-files", "-z", "--stage"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      // A path may itself hold a tab: only the first one ends the metadata.
      const tab = entry.indexOf("\t")
      const [mode, blob = ""] = entry.slice(0, tab).split(" ")
      return { path: entry.slice(tab + 1), blob, gitlink: mode === "160000" }
    })
  const files = entries.filter((entry) => !entry.gitlink)
  const batch = execFileSync("git", ["cat-file", "--batch"], {
    cwd: ROOT,
    input: files.map((entry) => entry.blob).join("\n") + "\n",
    maxBuffer: 1 << 30,
  })
  const texts = new Map(entries.map((entry) => [entry.path, ""]))
  let offset = 0
  for (const { path, blob } of files) {
    const headerEnd = batch.indexOf(0x0a, offset)
    const header = batch.subarray(offset, headerEnd).toString()
    const [sha, type, size = "x"] = header.split(" ")
    if (sha !== blob || type !== "blob" || !/^\d+$/.test(size)) {
      throw new Error(`git cat-file gave "${header}" for ${path}`)
    }
    texts.set(path, batch.subarray(headerEnd + 1, headerEnd + 1 + Number(size)).toString("utf8"))
    offset = headerEnd + 1 + Number(size) + 1
  }
  return texts
}

describe("privateDetailsIn", () => {
  const name = "exampleprivate"
  const names = new Set([sha256(name)])
  const kinds = (text: string) => privateDetailsIn(text, names).map((p) => `${p.line} ${p.kind}`)

  test("finds a listed name in any case and next to punctuation", () => {
    expect(kinds(`From ${name}'s copy.`)).toEqual(["1 name"])
    expect(kinds(`one\n\`${name.toUpperCase()}_key\``)).toEqual(["2 name"])
  })

  test("finds a home path on Linux and macOS, with or without a folder after it", () => {
    for (const home of ["home", "Users"]) {
      expect(kinds(`cd /${home}/someone/dev`)).toEqual(["1 home path"])
      expect(kinds(`cd /${home}/someone`)).toEqual(["1 home path"])
    }
  })

  test("passes text with neither", () => {
    expect(kinds("The first app's copy, in ~/.cache, /home/<user>/ or /usr/local/bin.")).toEqual([])
  })
})

describe("the tracked files", () => {
  const staged = stagedTexts()

  test("have no private repository's name in their paths", () => {
    expect([...staged.keys()].filter((path) => hasName(path, PRIVATE_NAMES))).toEqual([])
  })

  test("hold no private repository's name and no home path, staged or in the working tree", () => {
    const found = new Set<string>()
    for (const [path, stagedText] of staged) {
      const texts = [stagedText]
      const file = join(ROOT, path)
      if (statSync(file, { throwIfNoEntry: false })?.isFile())
        texts.push(readFileSync(file, "utf8"))
      const known = KNOWN_LEAKS.get(path)
      for (const text of texts) {
        if (text.includes("\0")) continue
        const problems = privateDetailsIn(text, PRIVATE_NAMES)
        for (const { line, kind, hash } of problems) {
          if (kind === "name" && known?.lines.has(hash)) continue
          found.add(`${path}, line ${line}: a ${kind === "name" ? "private name" : kind}`)
        }
        if (known) {
          const seen = new Map<string, number>()
          for (const { kind, hash } of problems) {
            if (kind === "name") seen.set(hash, (seen.get(hash) ?? 0) + 1)
          }
          for (const [hash, count] of known.lines) {
            const now = seen.get(hash) ?? 0
            if (now !== count) {
              found.add(`${path}: a known leak occurs ${now} times, ${count} in KNOWN_LEAKS`)
            }
          }
        }
      }
    }
    expect([...found]).toEqual([])
  })

  test("list known leaks only in files that are still tracked", () => {
    for (const path of KNOWN_LEAKS.keys()) expect([...staged.keys()]).toContain(path)
  })
})
