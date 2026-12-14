import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { afterEach, describe, expect, test } from "vite-plus/test"

import {
  checkForeignKeys,
  CheckForeignKeysRefusal,
  parseCheckForeignKeys,
  parseForeignKeyCheck,
} from "./check-foreign-keys.ts"

const MAIN = join(import.meta.dirname, "main.ts")

/** `cf d1 query --batch`'s output for PRAGMA foreign_key_check on a clean D1 database. */
const CLEAN = `[ { "results": [], "success": true, "meta": { "served_by": "v3-prod", "duration": 0.0733, "changes": 0, "last_row_id": 2, "changed_db": false, "rows_read": 6, "rows_written": 0 } } ]`

/** The same answer with the rows SQLite gives for a broken reference. */
function answerWith(results: unknown[]): string {
  return JSON.stringify([{ results, success: true, meta: {} }])
}

function brokenRows(): Record<string, unknown>[] {
  const file = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false })
  try {
    file.exec(`
      CREATE TABLE list (id text PRIMARY KEY);
      CREATE TABLE item (id text PRIMARY KEY, list_id text REFERENCES list (id));
      INSERT INTO item VALUES ('i', 'gone');
    `)
    return file.prepare("PRAGMA foreign_key_check").all()
  } finally {
    file.close()
  }
}

describe("parseForeignKeyCheck", () => {
  test("passes a clean database", () => {
    expect(parseForeignKeyCheck(CLEAN)).toEqual([])
  })

  test("reads the violations SQLite reports", () => {
    expect(parseForeignKeyCheck(answerWith(brokenRows()))).toEqual([
      { table: "item", rowid: 1, parent: "list", fkid: 0 },
    ])
  })

  test("refuses any other shape", () => {
    for (const output of [
      "",
      "not json",
      "{}",
      "[]",
      JSON.stringify([{ results: [], success: false }]),
      JSON.stringify([{ success: true }]),
      JSON.stringify([
        { results: [], success: true },
        { results: [], success: true },
      ]),
    ]) {
      expect(() => parseForeignKeyCheck(output), output).toThrow(CheckForeignKeysRefusal)
    }
  })
})

describe("checkForeignKeys", () => {
  test("asks cf for the check as a batch, and refuses a failed cf", () => {
    const calls: (readonly string[])[] = []
    expect(
      checkForeignKeys("app-db", (args) => {
        calls.push(args)
        return { status: 0, stdout: CLEAN, stderr: "" }
      }),
    ).toEqual([])
    expect(calls[0]?.slice(0, 4)).toEqual(["d1", "query", "app-db", "--batch"])
    expect(() =>
      checkForeignKeys("app-db", () => ({ status: 1, stdout: "", stderr: "Authentication error" })),
    ).toThrow("cf d1 query exited with 1: Authentication error")
  })
})

describe("app-kit check-foreign-keys", () => {
  let bin: string | undefined
  afterEach(() => {
    if (bin !== undefined) rmSync(bin, { recursive: true, force: true })
    bin = undefined
  })

  /** The command, with a `cf` on its PATH that prints `output` and exits with `status`. */
  function withCf(output: string, status = 0, ...args: string[]) {
    bin = mkdtempSync(join(tmpdir(), "app-kit-cf-"))
    writeFileSync(join(bin, "answer.json"), output)
    writeFileSync(join(bin, "cf"), `#!/bin/sh\ncat "${join(bin, "answer.json")}"\nexit ${status}\n`)
    chmodSync(join(bin, "cf"), 0o755)
    const child = spawnSync(process.execPath, [MAIN, "check-foreign-keys", ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
    })
    return { code: child.status, stdout: child.stdout, stderr: child.stderr }
  }

  test.skipIf(process.platform === "win32")(
    "passes, fails on a violation, and fails closed",
    () => {
      expect(withCf(CLEAN, 0, "app-db")).toMatchObject({
        code: 0,
        stdout: "No broken references in app-db.\n",
      })
      const broken = withCf(answerWith(brokenRows()), 0, "app-db")
      expect(broken.code).toBe(1)
      expect(broken.stderr).toContain("1 broken reference(s) in app-db")
      expect(broken.stderr).toContain("item row 1 → list (foreign key 0)")
      expect(withCf("oops", 0, "app-db").code).toBe(1)
      expect(withCf(CLEAN, 3, "app-db").code).toBe(1)
    },
  )

  test("names what is wrong with the arguments", () => {
    expect(parseCheckForeignKeys([])).toBe("give the D1 database's id")
    expect(parseCheckForeignKeys(["a", "b"])).toBe("unknown argument b")
    expect(parseCheckForeignKeys(["00000000-0000-4000-8000-000000000001"])).toEqual({
      database: "00000000-0000-4000-8000-000000000001",
    })
  })
})
