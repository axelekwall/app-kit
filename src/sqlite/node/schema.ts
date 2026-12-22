import type { DatabaseSync } from "node:sqlite"

import { MIGRATIONS_TABLE } from "../migrations.ts"
import { identifierName, tokenize, type Token } from "../sql.ts"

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
 * A table's SQL records its history: `ADD COLUMN` appends to it, a rebuild
 * renames it, and Drizzle Kit 0.x and 1.0 spell the same table differently
 * (1.0 names foreign keys, writes `.unique()` inline instead of as a unique
 * index, leaves `NOT NULL` off a text primary key, and does not qualify
 * columns with their table in a CHECK). So a table is described from SQLite's
 * own reading of it (`PRAGMA table_xinfo`, `foreign_key_list`, `index_list`),
 * plus what the pragmas do not report, read from its SQL clause by clause:
 * each column's COLLATE, ON CONFLICT and generated expression, the CHECK
 * expressions, and DEFERRABLE on foreign keys. Column order is not compared,
 * nor `NOT NULL` on a primary-key column (`nullableKeyColumns` reports that
 * on its own), nor whether a plain unique index on columns is a named index or
 * a constraint. A virtual table, a trigger and a view are compared by their
 * whole SQL.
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
    if (BOOKKEEPING.has(String(object.tbl_name))) continue
    const sql = typeof object.sql === "string" ? object.sql : ""
    if (type === "table") {
      const virtual = /^\s*CREATE\s+VIRTUAL\b/i.test(sql)
      described.set(
        `table ${name}`,
        virtual ? canonical(tokenize(sql)) : describeTable(file, name, sql),
      )
    } else if (type === "trigger" || type === "view") {
      described.set(`${type} ${name}`, canonical(tokenize(sql)))
    }
    // Indexes are part of their table's description.
  }
  return described
}

/** A column named with its table, `note.id`. */
export interface KeyColumn {
  readonly table: string
  readonly column: string
}

/**
 * The primary-key columns that can hold NULL, by `<table>.<column>` in lower
 * case. SQLite allows it in every key but an `INTEGER PRIMARY KEY`, which is
 * the rowid and has no index of its own, and those of a STRICT or WITHOUT
 * ROWID table, which it reports as NOT NULL.
 */
export function nullableKeyColumns(file: DatabaseSync): Map<string, KeyColumn> {
  const found = new Map<string, KeyColumn>()
  const tables = file
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table'")
    .all()
    .map((row) => String(row.name))
    .filter((name) => !name.startsWith("sqlite_") && !BOOKKEEPING.has(name))
  for (const table of tables) {
    const indexes = file.prepare(`PRAGMA index_list(${quote(table)})`).all()
    if (!indexes.some((index) => index.origin === "pk")) continue
    for (const column of file.prepare(`PRAGMA table_xinfo(${quote(table)})`).all()) {
      if (Number(column.pk) === 0 || Number(column.notnull) !== 0) continue
      const name = String(column.name)
      found.set(`${table}.${name}`.toLowerCase(), { table, column: name })
    }
  }
  return found
}

/**
 * Where a file and the baseline it is adopted onto disagree on whether a
 * primary-key column can hold NULL, one sentence each.
 */
export function keyDifferences(file: DatabaseSync, baseline: DatabaseSync): string[] {
  const inFile = nullableKeyColumns(file)
  const inBaseline = nullableKeyColumns(baseline)
  const sentences: string[] = []
  for (const [key, { table, column }] of [...inFile, ...inBaseline]) {
    if (inFile.has(key) === inBaseline.has(key)) continue
    sentences.push(
      inFile.has(key)
        ? `${table}.${column} can hold NULL in the file and is NOT NULL in the baseline`
        : `${table}.${column} is NOT NULL in the file and can hold NULL in the baseline`,
    )
  }
  return sentences.toSorted()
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
  const clauses = clausesOf(name, sql)
  const listed = file
    .prepare("SELECT strict, wr FROM pragma_table_list WHERE schema = 'main' AND name = ?")
    .get(name)
  const columns = file
    .prepare(`PRAGMA table_xinfo(${quoted})`)
    .all()
    .map((column) => {
      const columnName = String(column.name)
      const fallback =
        column.dflt_value === null ? "none" : canonical(tokenize(String(column.dflt_value)))
      return [
        columnName,
        column.type,
        Number(column.pk) > 0 ? `pk ${String(column.pk)}` : column.notnull ? "not null" : "null",
        `default ${fallback}`,
        `hidden ${String(column.hidden)}`,
        ...(clauses.columns.get(columnName.toLowerCase()) ?? []).toSorted(),
      ].join(" ")
    })
    .toSorted()
  const foreignKeys = groupBy(file.prepare(`PRAGMA foreign_key_list(${quoted})`).all(), "id")
    .map((rows) => {
      const first = rows[0] ?? {}
      const ordered = rows.toSorted((a, b) => Number(a.seq) - Number(b.seq))
      const from = ordered.map((row) => String(row.from))
      const pairs = ordered.map((row) => `${String(row.from)}→${String(row.to)}`)
      const deferrable =
        clauses.deferrable.get(foreignKeyKey(from, String(first.table))) ?? "not deferrable"
      return `references ${String(first.table)} (${pairs.join(", ")}) on update ${String(first.on_update)} on delete ${String(first.on_delete)} match ${String(first.match)} ${deferrable}`
    })
    .toSorted()
  const indexes = file
    .prepare(`PRAGMA index_list(${quoted})`)
    .all()
    .map((index) => describeIndex(file, name, index))
    .toSorted()
  return [
    `strict ${String(listed?.strict)}, without rowid ${String(listed?.wr)}`,
    `columns: ${columns.join("; ")}`,
    `foreign keys: ${foreignKeys.join("; ")}`,
    `indexes: ${indexes.join("; ")}`,
    `checks: ${clauses.checks.toSorted().join("; ")}`,
    `conflict clauses: ${clauses.conflicts.toSorted().join("; ")}`,
  ].join(" | ")
}

function describeIndex(file: DatabaseSync, table: string, index: Row): string {
  const name = String(index.name)
  const keys = file
    .prepare(`PRAGMA index_xinfo(${quote(name)})`)
    .all()
    .filter((column) => Number(column.key) === 1)
  // Every key with its collation and order, which a constraint's index has no SQL to show.
  const ordered = keys.map(
    (column) =>
      `${String(column.name)} collate ${String(column.coll)}${column.desc ? " desc" : ""}`,
  )
  if (index.origin === "pk") return `primary key (${ordered.join(", ")})`
  const plain =
    Number(index.partial) === 0 && keys.every((column) => Number(column.cid) >= 0 && !column.desc)
  // A unique constraint and a unique index on the same plain columns enforce the same thing.
  if (index.unique && plain) {
    const collated = keys.map((column) => `${String(column.name)} collate ${String(column.coll)}`)
    return `unique (${collated.join(", ")})`
  }
  const created = file
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(name)
  return typeof created?.sql === "string"
    ? canonical(tokenize(created.sql), table)
    : `${index.unique ? "unique " : ""}index ${name} (${ordered.join(", ")})`
}

interface Clauses {
  /** Each column's COLLATE, ON CONFLICT and generated expression, by its lower-case name. */
  readonly columns: Map<string, string[]>
  readonly checks: string[]
  /** DEFERRABLE clauses of foreign keys, by their columns and parent table. */
  readonly deferrable: Map<string, string>
  /**
   * ON CONFLICT clauses of table-level PRIMARY KEY and UNIQUE constraints, and
   * AUTOINCREMENT, written on the column or in the table's PRIMARY KEY.
   */
  readonly conflicts: string[]
}

/** The parts of a CREATE TABLE that the pragmas do not report, clause by clause. */
function clausesOf(table: string, sql: string): Clauses {
  const clauses: Clauses = { columns: new Map(), checks: [], deferrable: new Map(), conflicts: [] }
  const tokens = tokenize(sql)
  const open = tokens.findIndex((token) => token.text === "(")
  if (open === -1) return clauses
  for (const definition of splitTopLevel(tokens, open)) {
    let item = definition
    if (word(item[0]) === "CONSTRAINT") item = item.slice(2)
    const lead = word(item[0])
    if (lead === "CHECK" || lead === "PRIMARY" || lead === "UNIQUE" || lead === "FOREIGN") {
      collectConstraints(table, item, null, clauses)
      continue
    }
    const first = item[0]
    if (first === undefined) continue
    const column = identifierName(first)
    const extras = collectConstraints(table, item.slice(1), column, clauses)
    clauses.columns.set(column.toLowerCase(), extras)
  }
  return clauses
}

/**
 * Reads one column definition's constraints (`column` set) or one table
 * constraint, adding CHECKs, DEFERRABLE and table-level ON CONFLICT to
 * `clauses`, and returns the column's own COLLATE, ON CONFLICT and generated
 * clauses.
 */
function collectConstraints(
  table: string,
  item: readonly Token[],
  column: string | null,
  clauses: Clauses,
): string[] {
  const extras: string[] = []
  let constraint = column === null ? (word(item[0]) ?? "") : ""
  for (let index = 0; index < item.length; index++) {
    const current = word(item[index])
    if (current === "PRIMARY" || current === "UNIQUE" || current === "NOT" || current === "NULL") {
      if (!(current === "NULL" && constraint === "NOT")) constraint = current
    }
    if (current === "CHECK" && item[index + 1]?.text === "(") {
      const end = closing(item, index + 1)
      clauses.checks.push(`check ${canonical(item.slice(index + 1, end + 1), table)}`)
      index = end
    } else if (current === "COLLATE") {
      extras.push(`collate ${(item[index + 1]?.text ?? "").toLowerCase()}`)
      index++
    } else if (current === "ON" && word(item[index + 1]) === "CONFLICT") {
      const resolution = (item[index + 2]?.text ?? "").toLowerCase()
      if (column === null) {
        const open = item.findIndex((token) => token.text === "(")
        const target = open === -1 ? "" : canonical(item.slice(open, closing(item, open) + 1))
        clauses.conflicts.push(`${constraint.toLowerCase()} ${target} on conflict ${resolution}`)
      } else {
        extras.push(`${constraint.toLowerCase()} on conflict ${resolution}`)
      }
      index += 2
    } else if (current === "AUTOINCREMENT") {
      const of = column === null ? firstColumnList(item) : [column]
      clauses.conflicts.push(`autoincrement (${columnsKey(of)})`)
    } else if (current === "AS" && item[index + 1]?.text === "(") {
      const end = closing(item, index + 1)
      extras.push(`generated ${canonical(item.slice(index + 1, end + 1), table)}`)
      index = end
    } else if (
      current === "DEFERRABLE" ||
      (current === "NOT" && word(item[index + 1]) === "DEFERRABLE")
    ) {
      const from = column === null ? firstColumnList(item) : [column]
      const references = item.slice(0, index).findLastIndex((token) => word(token) === "REFERENCES")
      const parent = item[references + 1]
      const key = foreignKeyKey(from, parent === undefined ? "" : identifierName(parent))
      clauses.deferrable.set(key, canonical(item.slice(index)))
      break
    }
  }
  return extras
}

/** The column names in a table constraint's first parenthesis: `FOREIGN KEY (a, b)`. */
function firstColumnList(item: readonly Token[]): string[] {
  const open = item.findIndex((token) => token.text === "(")
  if (open === -1) return []
  // Each entry's first token: `(a COLLATE x DESC, b AUTOINCREMENT)` names a and b.
  return item.slice(open, closing(item, open)).flatMap((token, index, list) => {
    const next = list[index + 1]
    return (token.text === "(" || token.text === ",") && next !== undefined
      ? [identifierName(next)]
      : []
  })
}

function foreignKeyKey(from: readonly string[], parent: string): string {
  return `${columnsKey(from)}→${parent.toLowerCase()}`
}

function columnsKey(columns: readonly string[]): string {
  return columns.map((column) => column.toLowerCase()).join(",")
}

/** The comma-separated definitions inside the parenthesis that opens at `open`. */
export function splitTopLevel(tokens: readonly Token[], open: number): Token[][] {
  const items: Token[][] = [[]]
  let depth = 0
  for (let index = open + 1; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === undefined) break
    if (token.text === "(") depth++
    if (token.text === ")") {
      if (depth === 0) break
      depth--
    }
    if (token.text === "," && depth === 0) items.push([])
    else items.at(-1)?.push(token)
  }
  return items.filter((item) => item.length > 0)
}

/** The index of the `)` that closes the `(` at `open`, or the last token. */
function closing(tokens: readonly Token[], open: number): number {
  let depth = 0
  for (let index = open; index < tokens.length; index++) {
    if (tokens[index]?.text === "(") depth++
    else if (tokens[index]?.text === ")" && --depth === 0) return index
  }
  return tokens.length - 1
}

function word(token: Token | undefined): string | undefined {
  return token?.kind === "word" ? token.text.toUpperCase() : undefined
}

/**
 * Tokens as one canonical string, so the same SQL spelled by different tools
 * compares equal: one space between tokens, unquoted words in lower case
 * (SQLite's keywords and identifiers ignore case), quoted identifiers in
 * double quotes, and string literals exactly as written. With `table`, a
 * column qualified by that table loses the qualifier, as Drizzle Kit 1.0
 * writes it.
 */
export function canonical(tokens: readonly Token[], table?: string): string {
  const out: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === undefined) continue
    const next = tokens[index + 2]
    if (
      table !== undefined &&
      (token.kind === "word" || token.kind === "quoted") &&
      identifierName(token).toLowerCase() === table.toLowerCase() &&
      tokens[index + 1]?.text === "." &&
      (next?.kind === "word" || next?.kind === "quoted")
    ) {
      index++
      continue
    }
    if (token.kind === "word") out.push(token.text.toLowerCase())
    else if (token.kind === "quoted") out.push(quote(identifierName(token)))
    else out.push(token.text)
  }
  return out.join(" ")
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

function groupBy(rows: Row[], key: string): Row[][] {
  const groups = new Map<unknown, Row[]>()
  for (const row of rows) groups.set(row[key], [...(groups.get(row[key]) ?? []), row])
  return [...groups.values()]
}
