/**
 * Data-only SQL dumps of an app's tables, for moving its data between a
 * standalone file and D1 (D21). The schema is the migrations'; a dump holds
 * rows only, in one `INSERT` per row, with foreign keys deferred so table order
 * does not matter.
 */

import type { DatabaseSync, SQLOutputValue } from "node:sqlite"

import { MAX_STATEMENT_BYTES, splitStatements } from "../sqlite/rules.ts"
import { identifierName, tokenize, type Token } from "../sqlite/sql.ts"

/** Bookkeeping and SQLite's own tables, which a data move leaves to each side. */
function isAppTable(name: string): boolean {
  const lower = name.toLowerCase()
  return !(
    lower.startsWith("sqlite_") ||
    lower.startsWith("_cf_") ||
    lower === "d1_migrations" ||
    lower === "__drizzle_migrations"
  )
}

/** The app's ordinary tables, by name. Virtual tables and their shadow tables are left out. */
export function appTablesOf(file: DatabaseSync): string[] {
  return file
    .prepare(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name))
    .filter(isAppTable)
}

export function rowCountsOf(file: DatabaseSync): Map<string, number> {
  return new Map(
    appTablesOf(file).map((table) => [
      table,
      Number(file.prepare(`SELECT count(*) AS n FROM ${quote(table)}`).get()?.n),
    ]),
  )
}

/**
 * Every row of the app's tables as `INSERT`s, after `PRAGMA defer_foreign_keys
 * = on`, then the AUTOINCREMENT counters, so ids of deleted rows stay used.
 */
export function dumpRows(file: DatabaseSync): string {
  const lines = ["PRAGMA defer_foreign_keys = on;"]
  const tables = appTablesOf(file)
  for (const table of parentsFirst(file, tables)) {
    // Generated columns (hidden 2 and 3) are computed on the other side.
    const columns = file
      .prepare(`PRAGMA table_xinfo(${quote(table)})`)
      .all()
      .filter((column) => Number(column.hidden) === 0)
      .map((column) => String(column.name))
    const withoutRowid =
      file.prepare("SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?").get(table)
        ?.wr === 1
    // A table without rowid is ordered by its primary key, which it always has.
    const order = withoutRowid ? primaryKeyOf(file, table).map(quote).join(", ") : "rowid"
    const select = file.prepare(
      `SELECT ${columns.map(quote).join(", ")} FROM ${quote(table)} ORDER BY ${order}`,
    )
    select.setReadBigInts(true)
    const into = `INSERT INTO ${quote(table)} (${columns.map(quote).join(", ")}) VALUES (`
    for (const row of select.iterate()) {
      lines.push(`${into}${columns.map((column) => literal(row[column] ?? null)).join(", ")});`)
    }
  }
  const hasSequence =
    file.prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").get() !== undefined
  if (hasSequence) {
    const counters = file.prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name")
    // A counter can pass 2^53, where a number would round it.
    counters.setReadBigInts(true)
    for (const row of counters.all()) {
      if (!tables.includes(String(row.name))) continue
      lines.push(...sequenceStatements(String(row.name), row.seq ?? null))
    }
  }
  return `${lines.join("\n")}\n`
}

function sequenceStatements(table: string, seq: SQLOutputValue): string[] {
  return [
    `DELETE FROM sqlite_sequence WHERE name = ${literal(table)};`,
    `INSERT INTO sqlite_sequence (name, seq) VALUES (${literal(table)}, ${literal(seq)});`,
  ]
}

function primaryKeyOf(file: DatabaseSync, table: string): string[] {
  return file
    .prepare(`PRAGMA table_info(${quote(table)})`)
    .all()
    .filter((column) => Number(column.pk) > 0)
    .toSorted((a, b) => Number(a.pk) - Number(b.pk))
    .map((column) => String(column.name))
}

/** The `INSERT` triggers of the app's tables, which would write rows of their own during a move. */
export function insertTriggersOf(file: DatabaseSync): { name: string; sql: string }[] {
  return file
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
    .all()
    .map((row) => ({ name: String(row.name), sql: String(row.sql) }))
    .filter((trigger) => {
      const words = tokenize(trigger.sql).map((token) => token.text.toUpperCase())
      const on = words.indexOf("ON")
      return words.slice(0, on === -1 ? undefined : on).includes("INSERT")
    })
}

/**
 * The tables with each one's parents before it where the references allow, so
 * the dump applies even where foreign keys are not deferred; a cycle keeps
 * its tables in name order.
 */
function parentsFirst(file: DatabaseSync, tables: readonly string[]): string[] {
  const parents = new Map(
    tables.map((table) => [
      table,
      new Set(
        file
          .prepare(`PRAGMA foreign_key_list(${quote(table)})`)
          .all()
          .map((row) => String(row.table))
          .filter((parent) => parent !== table && tables.includes(parent)),
      ),
    ]),
  )
  const ordered: string[] = []
  let pending = [...tables]
  while (pending.length > 0) {
    const ready = pending.filter((table) =>
      [...(parents.get(table) ?? [])].every((parent) => ordered.includes(parent)),
    )
    const round = ready.length > 0 ? ready : pending.slice(0, 1)
    ordered.push(...round)
    pending = pending.filter((table) => !round.includes(table))
  }
  return ordered
}

/** A value as an SQL literal that reads back as the same value and storage class. */
export function literal(value: SQLOutputValue): string {
  if (value === null) return "NULL"
  if (typeof value === "bigint") return value.toString()
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NULL"
    if (!Number.isFinite(value)) return value > 0 ? "9e999" : "-9e999"
    if (Object.is(value, -0)) return "-0.0"
    // A REAL stays REAL: 1.0, not 1.
    const text = String(value)
    return /[.eE]/.test(text) ? text : `${text}.0`
  }
  if (typeof value === "string") {
    // A NUL byte ends a statement's text; the bytes as a blob, read back as text, do not.
    if (value.includes("\0")) return `CAST(X'${Buffer.from(value).toString("hex")}' AS TEXT)`
    return `'${value.replaceAll("'", "''")}'`
  }
  return `X'${Buffer.from(value).toString("hex")}'`
}

/** A dump that is not data for the app's tables. */
export class DumpError extends Error {}

export interface ParsedDump {
  /** The `INSERT`s into the app's tables, in order. */
  readonly inserts: string[]
  /** The AUTOINCREMENT counters, to set after the rows. */
  readonly sequences: string[]
  /** Rows per app table. */
  readonly rows: Map<string, number>
}

/**
 * The `INSERT`s of a data-only dump, ours or D1's export. Inserts into
 * bookkeeping (`d1_migrations`, `_cf_…`) are dropped, as is `PRAGMA
 * defer_foreign_keys`; `sqlite_sequence` writes are kept apart, to run after
 * the rows. Anything else is refused, so a dump with schema in it does not
 * half-apply.
 */
export function parseDump(sql: string): ParsedDump {
  const inserts: string[] = []
  const sequences: string[] = []
  const rows = new Map<string, number>()
  for (const [index, statement] of splitStatements(sql).entries()) {
    const words = statement.tokens.map((token) => token.text.toUpperCase())
    if (words[0] === "PRAGMA" && words[1] === "DEFER_FOREIGN_KEYS") continue
    if (words[0] === "DELETE" && words[1] === "FROM" && words[2] === "SQLITE_SEQUENCE") {
      sequences.push(statement.text)
      continue
    }
    // INSERT INTO t …, or INSERT INTO main.t ….
    const target = statement.tokens[3]?.text === "." ? statement.tokens[4] : statement.tokens[2]
    if (words[0] !== "INSERT" || words[1] !== "INTO" || target === undefined) {
      throw new DumpError(`statement ${index + 1} is not an INSERT: ${statement.text.slice(0, 80)}`)
    }
    const table = identifierName(target)
    if (table.toLowerCase() === "sqlite_sequence") {
      sequences.push(statement.text)
      continue
    }
    if (!isAppTable(table)) continue
    inserts.push(statement.text)
    rows.set(table, (rows.get(table) ?? 0) + rowsIn(statement.tokens))
  }
  return { inserts, sequences, rows }
}

/** The rows an `INSERT … VALUES (…), (…)` writes: its top-level parentheses after VALUES. */
function rowsIn(tokens: readonly Token[]): number {
  const values = tokens.findIndex((token) => token.text.toUpperCase() === "VALUES")
  if (values === -1) throw new DumpError("an INSERT without VALUES")
  let depth = 0
  let rows = 0
  for (const token of tokens.slice(values + 1)) {
    if (token.text === "(") {
      if (depth === 0) rows++
      depth++
    } else if (token.text === ")") depth--
  }
  return rows
}

/** The number of the first statement of `sql` over D1's limit of 100 KB, or null. */
export function oversizedStatement(sql: string): number | null {
  const encoder = new TextEncoder()
  for (const [index, statement] of splitStatements(sql).entries()) {
    if (encoder.encode(statement.text).length > MAX_STATEMENT_BYTES) return index + 1
  }
  return null
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}
