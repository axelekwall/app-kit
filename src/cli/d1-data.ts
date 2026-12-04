/**
 * `app-kit d1-data push|pull`: moves an app's rows between a standalone file
 * and D1 through the D1 HTTP API (D21). Both sides must already have the
 * schema, from the same migrations, and the receiving side must be empty. The
 * move checks the row count of every table afterwards, and foreign keys on a
 * file it filled.
 */

import { existsSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"

import { D1Api, type D1ApiOptions } from "./d1-api.ts"
import { dumpRows, insertTriggersOf, oversizedStatement, parseDump, rowCountsOf } from "./dump.ts"

export const D1_DATA_USAGE =
  "app-kit d1-data push <file> <database-id> | app-kit d1-data pull <database-id> <file>"

export type D1DataOptions =
  | { readonly direction: "push"; readonly file: string; readonly databaseId: string }
  | { readonly direction: "pull"; readonly file: string; readonly databaseId: string }

/** The options, or a message naming what is wrong with the arguments. */
export function parseD1Data(args: readonly string[]): D1DataOptions | string {
  const [direction, first, second, ...extra] = args
  if (direction !== "push" && direction !== "pull") return "say push or pull"
  if (first === undefined || second === undefined) return `${direction} needs two arguments`
  if (extra.length > 0) return `unknown argument ${extra[0] ?? ""}`
  return direction === "push"
    ? { direction, file: first, databaseId: second }
    : { direction, file: second, databaseId: first }
}

/** A move that cannot start, or did not end as it should. */
export class D1DataRefusal extends Error {}

/** The account and token from the environment, as `cf` reads them. */
export function credentialsFrom(
  env: Readonly<Record<string, string | undefined>>,
): Pick<D1ApiOptions, "accountId" | "token"> {
  const token = env.CLOUDFLARE_API_TOKEN
  const accountId = env.CLOUDFLARE_ACCOUNT_ID
  if (!token || !accountId) {
    throw new D1DataRefusal("set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID")
  }
  return { token, accountId }
}

/** Rows per table, moved. */
export type Moved = ReadonlyMap<string, number>

/** Copies the file's rows into an empty D1 database, and checks every table's count there. */
export async function pushData(file: string, api: D1Api): Promise<Moved> {
  const source = openExisting(file, true)
  let dump: string
  let counts: Map<string, number>
  try {
    // D1 runs them on every imported row, writing rows the dump writes again.
    const triggers = insertTriggersOf(source).map((trigger) => trigger.name)
    if (triggers.length > 0) {
      throw new D1DataRefusal(
        `INSERT triggers would write rows of their own during the import (${triggers.join(", ")}); drop them in a migration before the move and create them again after`,
      )
    }
    dump = dumpRows(source)
    counts = rowCountsOf(source)
  } finally {
    source.close()
  }
  // D1 has no rollback for an import, so a statement it would refuse stops the move here.
  const oversized = oversizedStatement(dump)
  if (oversized !== null) {
    throw new D1DataRefusal(
      `statement ${oversized} of the dump is over D1's 100 KB limit; a row that large cannot be imported`,
    )
  }
  const before = await remoteCounts(api, [...counts.keys()])
  const filled = [...before].filter(([, count]) => count > 0)
  if (filled.length > 0) {
    throw new D1DataRefusal(
      `the D1 database already has rows (${describe(filled)}); move into an empty one`,
    )
  }
  await api.importSql(dump)
  const after = await remoteCounts(api, [...counts.keys()])
  const differ = [...counts].filter(([table, count]) => after.get(table) !== count)
  if (differ.length > 0) {
    throw new D1DataRefusal(
      `the import left other row counts: ${differ.map(([table, count]) => `${table} ${String(after.get(table))} of ${count}`).join(", ")}; check D1 (Time Travel can restore it)`,
    )
  }
  return counts
}

/** Copies D1's rows into an empty file that has the same schema, in one transaction. */
export async function pullData(file: string, api: D1Api): Promise<Moved> {
  const target = openExisting(file, false)
  try {
    const filled = [...rowCountsOf(target)].filter(([, count]) => count > 0)
    if (filled.length > 0) {
      throw new D1DataRefusal(
        `${file} already has rows (${describe(filled)}); pull into an empty one`,
      )
    }
    // The file has D1's schema, from the same migrations.
    const virtual = target
      .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'virtual'")
      .all()
      .map((row) => String(row.name))
    if (virtual.length > 0) {
      throw new D1DataRefusal(
        `D1 cannot export a database with virtual tables (${virtual.join(", ")}); drop them in a migration, pull, then create and fill them again`,
      )
    }
    const tables = [...rowCountsOf(target).keys()]
    const { inserts, sequences, rows } = parseDump(await api.exportData(tables))
    const remote = await remoteCounts(api, tables)
    const triggers = insertTriggersOf(target)
    target.exec("BEGIN IMMEDIATE")
    try {
      target.exec("PRAGMA defer_foreign_keys = on")
      // The export holds what the triggers wrote; they come back before the commit.
      for (const trigger of triggers)
        target.exec(`DROP TRIGGER "${trigger.name.replaceAll('"', '""')}"`)
      for (const insert of inserts) target.exec(insert)
      for (const sequence of sequences) target.exec(sequence)
      for (const trigger of triggers) target.exec(trigger.sql)
      const broken = target.prepare("PRAGMA foreign_key_check").all()
      if (broken.length > 0) {
        throw new D1DataRefusal(`the rows break ${broken.length} reference(s); nothing was written`)
      }
      const after = rowCountsOf(target)
      const unknown = [...rows.keys()].filter((table) => !after.has(table))
      if (unknown.length > 0) {
        throw new D1DataRefusal(
          `the export has rows for tables the file does not have (${unknown.join(", ")}); nothing was written`,
        )
      }
      const differ = [...remote].filter(([table, count]) => after.get(table) !== count)
      if (differ.length > 0) {
        throw new D1DataRefusal(
          `the file would not hold D1's rows: ${differ.map(([table, count]) => `${table} ${String(after.get(table))} of ${count}`).join(", ")}; nothing was written`,
        )
      }
      target.exec("COMMIT")
    } catch (error) {
      if (target.isTransaction) target.exec("ROLLBACK")
      if (error instanceof D1DataRefusal) throw error
      throw new D1DataRefusal(
        `D1's rows do not apply to the file: ${error instanceof Error ? error.message : String(error)}; nothing was written`,
      )
    }
    return remote
  } finally {
    target.close()
  }
}

async function remoteCounts(api: D1Api, tables: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  for (const table of tables) {
    const [row] = await api.query(`SELECT count(*) AS n FROM "${table.replaceAll('"', '""')}"`)
    const count = Number(row?.n)
    if (!Number.isInteger(count)) {
      throw new D1DataRefusal(`D1 gave no row count for ${table}: ${JSON.stringify(row)}`)
    }
    counts.set(table, count)
  }
  return counts
}

function openExisting(file: string, readOnly: boolean): DatabaseSync {
  if (!existsSync(file)) throw new D1DataRefusal(`there is no database at ${file}`)
  // Foreign keys on, so the check in pullData sees violations deferred to the commit.
  return new DatabaseSync(file, { readOnly, enableForeignKeyConstraints: true })
}

function describe(counts: readonly (readonly [string, number])[]): string {
  return counts.map(([table, count]) => `${table} ${count}`).join(", ")
}

/** The moved rows as the command prints them. */
export function describeMoved(moved: Moved): string {
  return [...moved].map(([table, count]) => `  ${table}: ${count}`).join("\n")
}
