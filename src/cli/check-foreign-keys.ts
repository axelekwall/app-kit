/**
 * `app-kit check-foreign-keys <database-id>`: the check `worker.yml` runs after
 * applying D1 migrations. D1 applies a migration with foreign keys deferred,
 * and `PRAGMA defer_foreign_keys = off` discards violations rather than
 * failing, so a migration can commit broken references. This asks D1 through
 * `cf d1 query` and fails on any row of `PRAGMA foreign_key_check`.
 */

import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const CHECK_FOREIGN_KEYS_USAGE = "app-kit check-foreign-keys <database-id>"

/**
 * The D1 database's id, or a message naming what is wrong. `cf` 1.0.0-rc.6
 * accepts only the id (`cf d1 list`), not the database's or the binding's name.
 */
export function parseCheckForeignKeys(args: readonly string[]): { database: string } | string {
  const [database, ...extra] = args
  if (database === undefined || database.startsWith("--")) return "give the D1 database's id"
  if (extra.length > 0) return `unknown argument ${extra[0] ?? ""}`
  return { database }
}

/** A result the check cannot read as a pass or a list of violations. */
export class CheckForeignKeysRefusal extends Error {}

export interface ForeignKeyViolation {
  readonly table: string
  readonly rowid: number | null
  readonly parent: string
  readonly fkid: number
}

export interface CommandResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

/** Runs `cf` with `args`, as the app's script finds it on its PATH. */
function runCf(args: readonly string[]): CommandResult {
  const child = spawnSync("cf", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { CF_SEND_TELEMETRY: "false", ...process.env },
  })
  if (child.error !== undefined) {
    throw new CheckForeignKeysRefusal(`cannot run cf: ${child.error.message}`)
  }
  return { status: child.status, stdout: child.stdout, stderr: child.stderr }
}

/** The violations in `database`, or a refusal when `cf` fails or answers in another shape. */
export function checkForeignKeys(
  database: string,
  run: (args: readonly string[]) => CommandResult = runCf,
): ForeignKeyViolation[] {
  const folder = mkdtempSync(join(tmpdir(), "app-kit-foreign-keys-"))
  try {
    const batch = join(folder, "batch.json")
    writeFileSync(batch, JSON.stringify([{ sql: "PRAGMA foreign_key_check" }]))
    const result = run(["d1", "query", database, "--batch", `@${batch}`])
    if (result.status !== 0) {
      const output = `${result.stderr}${result.stdout}`.trim()
      throw new CheckForeignKeysRefusal(
        `cf d1 query exited with ${String(result.status)}${output === "" ? "" : `: ${output}`}`,
      )
    }
    return parseForeignKeyCheck(result.stdout)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/**
 * `cf d1 query --batch`'s output for the one statement: a JSON array with one
 * `{ results, success: true, meta }`. Anything else is refused, so a change
 * in `cf`'s output fails the job instead of passing it.
 */
export function parseForeignKeyCheck(output: string): ForeignKeyViolation[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    throw new CheckForeignKeysRefusal(`cf d1 query printed something other than JSON: ${output}`)
  }
  const [answer, ...more] = Array.isArray(parsed) ? (parsed as unknown[]) : []
  if (
    more.length > 0 ||
    typeof answer !== "object" ||
    answer === null ||
    (answer as { success?: unknown }).success !== true ||
    !Array.isArray((answer as { results?: unknown }).results)
  ) {
    throw new CheckForeignKeysRefusal(
      `cf d1 query answered in a shape this check does not know: ${output}`,
    )
  }
  return ((answer as { results: unknown[] }).results as Record<string, unknown>[]).map((row) => ({
    table: String(row.table),
    rowid: row.rowid === null || row.rowid === undefined ? null : Number(row.rowid),
    parent: String(row.parent),
    fkid: Number(row.fkid),
  }))
}

/** The violations as the command prints them, one per line. */
export function describeViolations(violations: readonly ForeignKeyViolation[]): string {
  return violations
    .map(
      (violation) =>
        `  ${violation.table} row ${violation.rowid ?? "(without rowid)"} → ${violation.parent} (foreign key ${violation.fkid})`,
    )
    .join("\n")
}
