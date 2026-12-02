import type { DatabaseSync } from "node:sqlite"

import { MIGRATIONS_TABLE } from "../migrations.ts"

/** Drizzle's journal before the move to `d1_migrations`. Adoption drops it. */
export const DRIZZLE_JOURNAL_TABLE = "__drizzle_migrations"

/** Tables that hold bookkeeping rather than the app's data. */
const BOOKKEEPING = new Set([MIGRATIONS_TABLE, DRIZZLE_JOURNAL_TABLE])

type Row = Record<string, unknown>

/** The app's tables: not SQLite's own and not a migration journal. */
export function appTables(file: DatabaseSync): string[] {
  return file
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )
    .all()
    .map((row) => String(row.name))
    .filter((name) => !BOOKKEEPING.has(name))
}

/**
 * A description of every table, index, trigger and view in a file, keyed by
 * `<type> <name>`, that two files built by different migration histories share
 * when they hold the same schema.
 *
 * Tables are described from SQLite's own reading of them (`PRAGMA
 * table_xinfo`, `foreign_key_list`, `index_list`) rather than their SQL,
 * because the SQL records the history: `ADD COLUMN` appends to it, a rebuild
 * renames it, and Drizzle Kit 0.x and 1.0 spell the same table differently.
 * What the pragmas do not report (CHECK expressions, collations,
 * AUTOINCREMENT, ON CONFLICT clauses) is read from the SQL and compared as
 * text. Column order is not compared, and neither is NOT NULL on a primary
 * key column: Kit 0.x wrote it and 1.0 does not. Indexes are compared by what
 * they index, so SQLite's numbered `sqlite_autoindex_` names do not matter.
 * Triggers and views are compared by their SQL, normalised.
 */
export function describeSchema(file: DatabaseSync): Map<string, string> {
  const described = new Map<string, string>()
  const objects = file
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name",
    )
    .all()
  for (const object of objects) {
    const type = String(object.type)
    const name = String(object.name)
    const table = String(object.tbl_name)
    if (BOOKKEEPING.has(table)) continue
    const sql = typeof object.sql === "string" ? object.sql : ""
    if (type === "table") described.set(`table ${name}`, describeTable(file, name, sql))
    else if (type === "trigger" || type === "view") described.set(`${type} ${name}`, normalise(sql))
    // Indexes are part of their table's description.
  }
  return described
}

/**
 * The first difference between two descriptions, as a sentence naming the
 * object, or null when they hold the same schema.
 */
export function firstSchemaDifference(
  file: ReadonlyMap<string, string>,
  expected: ReadonlyMap<string, string>,
): string | null {
  for (const key of [...new Set([...expected.keys(), ...file.keys()])].toSorted()) {
    const have = file.get(key)
    const want = expected.get(key)
    if (have === want) continue
    if (have === undefined) return `the file has no ${key}`
    if (want === undefined) return `the file has a ${key} the baseline does not create`
    return `${key} differs: the file has ${have}; the baseline has ${want}`
  }
  return null
}

function describeTable(file: DatabaseSync, name: string, sql: string): string {
  const quoted = quote(name)
  const listed = file
    .prepare(`SELECT strict, wr FROM pragma_table_list WHERE schema = 'main' AND name = ?`)
    .get(name)
  const columns = file
    .prepare(`PRAGMA table_xinfo(${quoted})`)
    .all()
    .map((column) =>
      [
        column.name,
        column.type,
        Number(column.pk) > 0 ? `pk ${String(column.pk)}` : column.notnull ? "not null" : "null",
        `default ${String(column.dflt_value)}`,
        `hidden ${String(column.hidden)}`,
      ].join(" "),
    )
    .toSorted()
  const foreignKeys = groupBy(file.prepare(`PRAGMA foreign_key_list(${quoted})`).all(), "id")
    .map((rows) => {
      const first = rows[0] ?? {}
      const pairs = rows
        .toSorted((a, b) => Number(a.seq) - Number(b.seq))
        .map((row) => `${String(row.from)}→${String(row.to)}`)
      return `references ${String(first.table)} (${pairs.join(", ")}) on update ${String(first.on_update)} on delete ${String(first.on_delete)} match ${String(first.match)}`
    })
    .toSorted()
  const indexes = file
    .prepare(`PRAGMA index_list(${quoted})`)
    .all()
    .map((index) => describeIndex(file, index))
    .toSorted()
  return [
    `strict ${String(listed?.strict)}, without rowid ${String(listed?.wr)}`,
    `columns: ${columns.join("; ")}`,
    `foreign keys: ${foreignKeys.join("; ")}`,
    `indexes: ${indexes.join("; ")}`,
    `clauses: ${clausesOf(sql).join("; ")}`,
  ].join(" | ")
}

function describeIndex(file: DatabaseSync, index: Row): string {
  const name = String(index.name)
  const keys = file
    .prepare(`PRAGMA index_xinfo(${quote(name)})`)
    .all()
    .filter((column) => Number(column.key) === 1)
    .map(
      (column) =>
        `${column.cid === -2 ? "<expression>" : String(column.name)} ${column.desc ? "desc" : "asc"} ${String(column.coll)}`,
    )
  const origin = String(index.origin)
  // A named index is compared by its SQL too, which holds its expressions and its WHERE clause.
  const created =
    origin === "c"
      ? file.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(name)
      : undefined
  return [
    origin === "c" ? `index ${name}` : origin === "pk" ? "primary key" : "unique constraint",
    index.unique ? "unique" : "",
    `(${keys.join(", ")})`,
    created ? normalise(String(created.sql)) : "",
  ]
    .filter(Boolean)
    .join(" ")
}

/**
 * The parts of a CREATE TABLE that the pragmas do not report, in order of
 * appearance and with their constraint names dropped: each CHECK expression,
 * COLLATE, AUTOINCREMENT, ON CONFLICT and GENERATED clause.
 */
function clausesOf(sql: string): string[] {
  const text = normalise(sql)
  const clauses: string[] = []
  const pattern = /\b(check\s*\(|collate\s+\w+|autoincrement|on conflict\s+\w+|generated always)/gi
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const keyword = match[0].toLowerCase()
    if (keyword.startsWith("check")) {
      const end = closingParenthesis(text, match.index + match[0].length - 1)
      clauses.push(`check ${text.slice(match.index + match[0].length - 1, end + 1)}`)
      pattern.lastIndex = end + 1
    } else {
      clauses.push(keyword.replace(/\s+/g, " "))
    }
  }
  return clauses.toSorted()
}

function closingParenthesis(text: string, open: number): number {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if (text[index] === "(") depth++
    else if (text[index] === ")" && --depth === 0) return index
  }
  return text.length - 1
}

/**
 * SQL with its identifier quotes removed and its whitespace collapsed, so the
 * same statement spelled by different tools compares equal. String literals
 * are kept as written.
 */
export function normalise(sql: string): string {
  let out = ""
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index] ?? ""
    if (char === "'") {
      const end = sql.indexOf("'", index + 1)
      const stop = end === -1 ? sql.length : end
      out += sql.slice(index, stop + 1)
      index = stop
      // A doubled quote inside a literal continues it.
      while (sql[index + 1] === "'") {
        const next = sql.indexOf("'", index + 2)
        const last = next === -1 ? sql.length : next
        out += sql.slice(index + 1, last + 1)
        index = last
      }
    } else if (char === '"' || char === "`" || char === "[" || char === "]") {
      continue
    } else if (/\s/.test(char)) {
      out += " "
    } else {
      out += char
    }
  }
  return out
    .replace(/ {2,}/g, " ")
    .replace(/ ?([(),;]) ?/g, "$1")
    .trim()
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

function groupBy(rows: Row[], key: string): Row[][] {
  const groups = new Map<unknown, Row[]>()
  for (const row of rows) groups.set(row[key], [...(groups.get(row[key]) ?? []), row])
  return [...groups.values()]
}
