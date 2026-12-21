import { DatabaseSync, type SQLInputValue } from "node:sqlite"

import { compareMigrationNames } from "../migrations.ts"
import { splitStatements, type MigrationProblem, type Statement } from "../rules.ts"
import { identifierName, tokenize, type Token } from "../sql.ts"
import { foreignKeyViolations, type Migration } from "./migrations.ts"
import { nullableKeyColumns, splitTopLevel } from "./schema.ts"

export interface ReplayOptions {
  /**
   * `INSERT` statements that give a table its row, for a table whose CHECK
   * constraints refuse the generated one. Each runs when its table is empty.
   */
  readonly rows?: string
}

/** Supplied rows that are not `INSERT`s. */
export class SuppliedRowsError extends Error {}

/**
 * Rule 5 of the migration check: replays the migrations in `cf`'s order into
 * an empty in-memory database with foreign keys on, each in one transaction
 * as D1 runs it. Before each migration every empty table gets a row, so a
 * migration that loses rows or references through a foreign key action (a
 * cascade, SET NULL, SET DEFAULT), leaves a broken reference, or fails on the rows D1's
 * database will hold is found here. Rows a migration deletes itself, and
 * references it updates itself, in a table it names, are its own business. A table that cannot be
 * given a row is reported as untestable rather than skipped. The replay stops
 * at the first migration that fails, since later ones build on it.
 */
export function replayMigrations(
  migrations: readonly Migration[],
  options: ReplayOptions = {},
): MigrationProblem[] {
  const supplied = suppliedRows(options.rows ?? "")
  const problems: MigrationProblem[] = []
  const untestable = new Set<string>()
  const file = new DatabaseSync(":memory:")
  try {
    file.exec("PRAGMA foreign_keys = ON")
    for (const migration of migrations.toSorted((a, b) => compareMigrationNames(a.name, b.name))) {
      for (const [table, reason] of seed(file, supplied)) {
        if (untestable.has(table)) continue
        untestable.add(table)
        problems.push({
          rule: "untestable",
          migration: migration.name,
          message: `table ${table} cannot be given a row (${reason}), so the migrations from here on are not tested against its rows; supply one with --rows`,
        })
      }
      const result = replay(file, migration)
      problems.push(...result.problems)
      if (result.failed) break
    }
    return problems
  } finally {
    file.close()
  }
}

/**
 * The primary keys that can hold NULL once every migration is applied, each
 * under the last migration that created its table, a rebuild included. Drizzle Kit 1.0 writes `.notNull()` on
 * a text key without `NOT NULL`, and SQLite then accepts any number of NULL
 * keys. A caller reports these as warnings: every history Kit 1.0 wrote has
 * them, and an applied migration cannot be edited. Empty when a migration
 * fails, which `replayMigrations` reports.
 */
export function checkPrimaryKeys(migrations: readonly Migration[]): MigrationProblem[] {
  const file = new DatabaseSync(":memory:")
  let nullable = new Map<string, MigrationProblem>()
  try {
    for (const migration of migrations.toSorted((a, b) => compareMigrationNames(a.name, b.name))) {
      const statements = splitStatements(migration.sql)
      file.exec("BEGIN")
      for (const statement of statements) {
        if (TRANSACTION.has(statement.tokens[0]?.text.toUpperCase() ?? "")) continue
        file.exec(statement.text)
      }
      file.exec("COMMIT")
      const before = nullable
      const created = tablesCreatedBy(statements)
      nullable = new Map(
        [...nullableKeyColumns(file)].map(([key, { table, column }]) => [
          key,
          (created.has(table.toLowerCase()) ? undefined : before.get(key)) ?? {
            rule: "nullable-primary-key",
            migration: migration.name,
            message: `${table}.${column} is in a primary key and can hold NULL; add NOT NULL to its column in the SQL while the migration is not applied yet, or in the table's next rebuild`,
          },
        ]),
      )
    }
    return [...nullable.values()].toSorted(
      (a, b) =>
        compareMigrationNames(a.migration ?? "", b.migration ?? "") ||
        a.message.localeCompare(b.message),
    )
  } catch {
    return []
  } finally {
    file.close()
  }
}

/** The tables a migration creates or renames another to, in lower case. */
function tablesCreatedBy(statements: readonly Statement[]): Set<string> {
  const created = new Set<string>()
  for (const { tokens } of statements) {
    const words = tokens.map((token) => (token.kind === "word" ? token.text.toUpperCase() : ""))
    let name: Token | undefined
    if (words[0] === "CREATE" && words[1] === "TABLE" && words[2] !== "IF") {
      // The name, or main.t, ends at the column list or at AS SELECT.
      name = tokens[tokens.findIndex((token, at) => token.text === "(" || words[at] === "AS") - 1]
    } else if (words[0] === "ALTER") {
      const rename = words.indexOf("RENAME")
      if (rename !== -1 && words[rename + 1] === "TO") name = tokens[rename + 2]
    }
    if (name !== undefined) created.add(identifierName(name).toLowerCase())
  }
  return created
}

function replay(
  file: DatabaseSync,
  migration: Migration,
): { problems: MigrationProblem[]; failed: boolean } {
  const problem = (message: string): MigrationProblem => ({
    rule: "replay",
    migration: migration.name,
    message,
  })
  const statements = splitStatements(migration.sql)
  const own = tablesWrittenBy(statements)
  const before = rowCounts(file)
  const referencesBefore = referenceCounts(file)
  const brokenBefore = foreignKeyViolations(file)
  file.exec("BEGIN")
  for (const [index, statement] of statements.entries()) {
    // Rule 4 reports these; running one would end the replay's own transaction.
    if (TRANSACTION.has(statement.tokens[0]?.text.toUpperCase() ?? "")) continue
    try {
      file.exec(statement.text)
    } catch (error) {
      file.exec("ROLLBACK")
      return {
        problems: [
          problem(`statement ${index + 1} fails with a row in every table: ${messageOf(error)}`),
        ],
        failed: true,
      }
    }
  }
  try {
    file.exec("COMMIT")
  } catch (error) {
    if (file.isTransaction) file.exec("ROLLBACK")
    return {
      problems: [problem(`fails at commit with a row in every table: ${messageOf(error)}`)],
      failed: true,
    }
  }
  const found: MigrationProblem[] = []
  // A table the migration renames is followed to its new name.
  const renamed = renamesIn(statements, [...before.keys()])
  const after = new Map([...rowCounts(file)].map(([table, count]) => [table.toLowerCase(), count]))
  const ownTable = (table: string, names: Set<string>) =>
    names.has(table.toLowerCase()) || names.has(renamed(table))
  const countAfter = (table: string) => after.get(renamed(table))
  for (const [table, count] of before) {
    const now = countAfter(table)
    if (now !== undefined && now < count && !ownTable(table, own.deletes)) {
      found.push(problem(`deletes ${count - now} of ${count} rows from ${table}`))
    }
  }
  const referencesAfter = new Map(
    referenceCounts(file).map((reference) => [referenceKey(reference), reference.count]),
  )
  for (const { table, columns, count } of referencesBefore) {
    const now = referencesAfter.get(referenceKey({ table: renamed(table), columns }))
    // References lost with their rows are reported as deleted rows above.
    const deleted = (before.get(table) ?? 0) - (countAfter(table) ?? 0)
    const cleared = now === undefined ? 0 : count - now - Math.max(deleted, 0)
    if (cleared > 0 && !ownTable(table, own.updates)) {
      found.push(
        problem(`clears ${cleared} of ${count} references in ${table} (${columns.join(", ")})`),
      )
    }
  }
  for (const [key, count] of foreignKeyViolations(file)) {
    const added = count - (brokenBefore.get(key) ?? 0)
    if (added > 0) found.push(problem(`leaves ${added} broken references: ${key}`))
  }
  return { problems: found, failed: false }
}

const TRANSACTION = new Set(["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"])

/**
 * The tables a migration names, in lower case: those it may delete rows from
 * (`DELETE FROM`, `UPDATE OR REPLACE`), and those it may clear references in
 * (any `UPDATE`, and the former).
 */
function tablesWrittenBy(statements: readonly Statement[]): {
  deletes: Set<string>
  updates: Set<string>
} {
  const deletes = new Set<string>()
  const updates = new Set<string>()
  for (const statement of statements) {
    const tokens = withoutCte(statement.tokens)
    const first = tokens[0]?.text.toUpperCase()
    let at = first === "DELETE" && tokens[1]?.text.toUpperCase() === "FROM" ? 2 : -1
    let deleting = at !== -1
    if (first === "UPDATE") {
      at = 1
      // UPDATE OR REPLACE t … deletes the rows it conflicts with.
      if (tokens[1]?.text.toUpperCase() === "OR") {
        deleting = tokens[2]?.text.toUpperCase() === "REPLACE"
        at = 3
      }
    }
    // A schema-qualified name: main.t.
    if (at !== -1 && tokens[at + 1]?.text === ".") at += 2
    const name = tokens[at]
    if (at === -1 || name === undefined) continue
    const table = identifierName(name).toLowerCase()
    updates.add(table)
    if (deleting) deletes.add(table)
  }
  return { deletes, updates }
}

/**
 * Follows `ALTER TABLE … RENAME TO …` through the migration's statements:
 * each of `tables` to the lower-case name it has afterwards.
 */
function renamesIn(statements: readonly Statement[], tables: readonly string[]) {
  const current = new Map(tables.map((table) => [table.toLowerCase(), table.toLowerCase()]))
  for (const { tokens } of statements) {
    if (tokens[0]?.text.toUpperCase() !== "ALTER" || tokens[1]?.text.toUpperCase() !== "TABLE") {
      continue
    }
    // A schema-qualified name: main.t.
    const at = tokens[3]?.text === "." ? 4 : 2
    const from = tokens[at]
    const to = tokens[at + 3]
    if (
      from === undefined ||
      to === undefined ||
      tokens[at + 1]?.text.toUpperCase() !== "RENAME" ||
      tokens[at + 2]?.text.toUpperCase() !== "TO"
    ) {
      continue
    }
    const old = identifierName(from).toLowerCase()
    for (const [table, name] of current) {
      if (name === old) current.set(table, identifierName(to).toLowerCase())
    }
  }
  return (table: string): string => current.get(table.toLowerCase()) ?? table.toLowerCase()
}

/** A statement's tokens after a leading `WITH … AS (…)` clause, from the statement it prefixes. */
function withoutCte(tokens: readonly Token[]): readonly Token[] {
  if (tokens[0]?.text.toUpperCase() !== "WITH") return tokens
  let depth = 0
  for (const [index, token] of tokens.entries()) {
    if (token.text === "(") depth++
    else if (token.text === ")") depth--
    else if (
      depth === 0 &&
      token.kind === "word" &&
      /^(DELETE|UPDATE|INSERT|REPLACE|SELECT)$/i.test(token.text)
    ) {
      return tokens.slice(index)
    }
  }
  return tokens
}

/**
 * The tables the replay seeds and counts: ordinary ones. A virtual table and
 * its shadow tables are left to the module that owns them.
 */
function ordinaryTables(file: DatabaseSync): string[] {
  return file
    .prepare(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name))
}

function rowCounts(file: DatabaseSync): Map<string, number> {
  return new Map(
    ordinaryTables(file).map((table) => [
      table,
      Number(file.prepare(`SELECT count(*) AS n FROM ${quote(table)}`).get()?.n),
    ]),
  )
}

interface References {
  readonly table: string
  readonly columns: readonly string[]
  readonly count: number
}

function referenceKey(reference: Pick<References, "table" | "columns">): string {
  return `${reference.table.toLowerCase()} (${reference.columns.join(", ").toLowerCase()})`
}

/**
 * For each foreign key, how many rows reference a parent: with every column
 * set, and, for a key with a SET DEFAULT action, not reset to the defaults.
 */
function referenceCounts(file: DatabaseSync): References[] {
  const counts: References[] = []
  for (const table of ordinaryTables(file)) {
    const defaults = new Map(
      file
        .prepare(`PRAGMA table_xinfo(${quote(table)})`)
        .all()
        .map((column) => [String(column.name), column.dflt_value]),
    )
    for (const key of foreignKeysOf(file, table)) {
      const conditions = key.from.map((column) => `${quote(column)} IS NOT NULL`)
      if (key.setsDefault) {
        const reset = key.from.map((column) => {
          const value = defaults.get(column)
          return `${quote(column)} IS ${typeof value === "string" ? `(${value})` : "NULL"}`
        })
        conditions.push(`NOT (${reset.join(" AND ")})`)
      }
      const row = file
        .prepare(`SELECT count(*) AS n FROM ${quote(table)} WHERE ${conditions.join(" AND ")}`)
        .get()
      counts.push({ table, columns: key.from, count: Number(row?.n) })
    }
  }
  return counts
}

/**
 * Gives every empty table one row, parents before children, and returns the
 * tables that could not be given one, with the reason.
 */
function seed(file: DatabaseSync, supplied: ReadonlyMap<string, string[]>): Map<string, string> {
  const failed = new Map<string, string>()
  let pending = ordinaryTables(file).filter((table) => isEmpty(file, table))
  while (pending.length > 0) {
    const ready = pending.filter((table) =>
      parentsOf(file, table).every((parent) => parent === table || !isEmpty(file, parent)),
    )
    // A cycle, or a parent that could not be seeded: try the rest as they are.
    const round = ready.length > 0 ? ready : pending
    for (const table of round) {
      const reason = insertRow(file, table, supplied.get(table.toLowerCase()))
      if (reason !== null) failed.set(table, reason)
    }
    pending = pending.filter((table) => !round.includes(table))
  }
  return failed
}

/**
 * Integers are tried large first, so a seed migration's own `id = 1` does not
 * collide with the generated row, then small, for a CHECK such as `IN (0, 1)`.
 */
const INTEGERS = [7_340_033, 1]

function insertRow(
  file: DatabaseSync,
  table: string,
  statements: string[] | undefined,
): string | null {
  if (statements !== undefined) {
    try {
      for (const statement of statements) file.exec(statement)
      return null
    } catch (error) {
      return `the supplied row fails: ${messageOf(error)}`
    }
  }
  const columns = file
    .prepare(`PRAGMA table_xinfo(${quote(table)})`)
    .all()
    .filter((column) => Number(column.hidden) === 0)
  const keys = foreignKeysOf(file, table)
  const required = new Set(
    columns
      .filter((column) => (column.notnull && column.dflt_value === null) || Number(column.pk) > 0)
      .map((column) => String(column.name)),
  )
  for (const key of keys) for (const from of key.from) required.add(from)
  // Every column first, so CHECKs and indexes on optional ones are exercised; then only what must be set.
  // The values a CHECK lists come last, so they change nothing for a table that takes a generated row.
  const listed = listedValues(file, table)
  const attempts = [
    ...INTEGERS.map((integer) => ({ integer, listed: new Map<string, SQLInputValue>() })),
    ...(listed.size > 0 ? INTEGERS.map((integer) => ({ integer, listed })) : []),
  ]
  let last = ""
  for (const { integer, listed: allowed } of attempts) {
    const values = new Map<string, SQLInputValue>()
    for (const column of columns) {
      const name = String(column.name)
      values.set(name, allowed.get(name.toLowerCase()) ?? valueFor(table, column, integer))
    }
    for (const key of keys) {
      const references =
        key.parent === table
          ? key.to.map((to) => values.get(to) ?? null)
          : parentRow(file, key.parent, key.to)
      key.from.forEach((from, index) => values.set(from, references?.[index] ?? null))
    }
    const all = [...values.keys()]
    for (const names of [all, all.filter((name) => required.has(name))]) {
      const statement =
        names.length === 0
          ? `INSERT INTO ${quote(table)} DEFAULT VALUES`
          : `INSERT INTO ${quote(table)} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`
      const reason = tryInsert(
        file,
        statement,
        names.map((name) => values.get(name) ?? null),
      )
      if (reason === null) return null
      last = reason
    }
  }
  return last
}

function tryInsert(file: DatabaseSync, statement: string, params: SQLInputValue[]): string | null {
  try {
    file.prepare(statement).run(...params)
    return null
  } catch (error) {
    return messageOf(error)
  }
}

/** A value of the column's type affinity, as SQLite derives it from the declared type. */
function valueFor(table: string, column: Record<string, unknown>, integer: number): SQLInputValue {
  const type = (typeof column.type === "string" ? column.type : "").toUpperCase()
  if (type.includes("INT")) return integer
  if (/CHAR|CLOB|TEXT/.test(type)) return `${table}.${String(column.name)}`
  if (type.includes("BLOB")) return new Uint8Array([0])
  if (/REAL|FLOA|DOUB/.test(type)) return integer + 0.5
  if (type === "") return `${table}.${String(column.name)}`
  return integer
}

/**
 * For each column with a `CHECK (column IN (…))` over plain literals, the first
 * of them, by the column's lower-case name. Only a candidate for the generated
 * row: the insert itself says whether the table takes it, so a list found
 * inside a longer expression does no harm.
 */
function listedValues(file: DatabaseSync, table: string): Map<string, SQLInputValue> {
  const values = new Map<string, SQLInputValue>()
  const sql = file
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table)?.sql
  const tokens = tokenize(typeof sql === "string" ? sql : "")
  for (const [index, token] of tokens.entries()) {
    const column = tokens[index - 1]
    if (token.kind !== "word" || token.text.toUpperCase() !== "IN") continue
    if (tokens[index + 1]?.text !== "(" || column === undefined) continue
    if (column.kind !== "word" && column.kind !== "quoted") continue
    const name = identifierName(column).toLowerCase()
    for (const item of splitTopLevel(tokens, index + 1)) {
      const value = literalOf(item)
      if (value === undefined || values.has(name)) continue
      values.set(name, value)
    }
  }
  return values
}

/**
 * The value of a string or number literal, signed or not; undefined for
 * anything else. An integer is a bigint: `node:sqlite` binds a number as a
 * REAL, which loses digits past 2^53 and is '1.0' in a text column.
 */
function literalOf(item: readonly Token[]): SQLInputValue | undefined {
  const signed = item[0]?.text === "-" || item[0]?.text === "+"
  const literal = item[signed ? 1 : 0]
  if (literal === undefined || item.length !== (signed ? 2 : 1)) return undefined
  if (literal.kind === "string" && !signed) return literal.text.slice(1, -1).replaceAll("''", "'")
  if (literal.kind !== "number") return undefined
  const negative = item[0]?.text === "-"
  if (/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(literal.text)) {
    return negative ? -BigInt(literal.text) : BigInt(literal.text)
  }
  return negative ? -Number(literal.text) : Number(literal.text)
}

interface ForeignKey {
  readonly parent: string
  /** The columns on both sides, as their tables declare them. */
  readonly from: string[]
  readonly to: string[]
  /** Whether a delete or update of the parent resets the columns to their defaults. */
  readonly setsDefault: boolean
}

function foreignKeysOf(file: DatabaseSync, table: string): ForeignKey[] {
  const keys = new Map<number, ForeignKey>()
  const rows = file
    .prepare(`PRAGMA foreign_key_list(${quote(table)})`)
    .all()
    .toSorted((a, b) => Number(a.seq) - Number(b.seq))
  // SQLite matches a foreign key's column names without regard to case.
  const ownColumns = declaredColumns(file, table)
  for (const row of rows) {
    const id = Number(row.id)
    const key = keys.get(id) ?? {
      parent: String(row.table),
      from: [],
      to: [],
      setsDefault: row.on_delete === "SET DEFAULT" || row.on_update === "SET DEFAULT",
    }
    key.from.push(declared(ownColumns, String(row.from)))
    key.to.push(row.to === null ? "" : String(row.to))
    keys.set(id, key)
  }
  return [...keys.values()].map((key) => {
    if (key.to.some((to) => to === "")) return { ...key, to: primaryKeyOf(file, key.parent) }
    const parentColumns = declaredColumns(file, key.parent)
    return { ...key, to: key.to.map((to) => declared(parentColumns, to)) }
  })
}

function declaredColumns(file: DatabaseSync, table: string): Map<string, string> {
  return new Map(
    file
      .prepare(`PRAGMA table_xinfo(${quote(table)})`)
      .all()
      .map((column) => [String(column.name).toLowerCase(), String(column.name)]),
  )
}

function declared(columns: ReadonlyMap<string, string>, name: string): string {
  return columns.get(name.toLowerCase()) ?? name
}

function primaryKeyOf(file: DatabaseSync, table: string): string[] {
  return file
    .prepare(`PRAGMA table_info(${quote(table)})`)
    .all()
    .filter((column) => Number(column.pk) > 0)
    .toSorted((a, b) => Number(a.pk) - Number(b.pk))
    .map((column) => String(column.name))
}

function parentsOf(file: DatabaseSync, table: string): string[] {
  return foreignKeysOf(file, table).map((key) => key.parent)
}

function parentRow(file: DatabaseSync, parent: string, columns: string[]): SQLInputValue[] | null {
  try {
    const row = file
      .prepare(`SELECT ${columns.map(quote).join(", ")} FROM ${quote(parent)} LIMIT 1`)
      .get()
    return row === undefined ? null : columns.map((column) => row[column] as SQLInputValue)
  } catch {
    return null
  }
}

function isEmpty(file: DatabaseSync, table: string): boolean {
  try {
    return file.prepare(`SELECT 1 FROM ${quote(table)} LIMIT 1`).get() === undefined
  } catch {
    return false
  }
}

/** The supplied `INSERT`s, by the table each inserts into, in lower case. */
function suppliedRows(sql: string): Map<string, string[]> {
  const byTable = new Map<string, string[]>()
  for (const [index, statement] of splitStatements(sql).entries()) {
    const tokens = statement.tokens
    const into = tokens.findIndex(
      (token) => token.kind === "word" && token.text.toUpperCase() === "INTO",
    )
    const first = tokens[0]
    // INSERT INTO t …, or INSERT INTO main.t ….
    const target = tokens[into + 2]?.text === "." ? tokens[into + 3] : tokens[into + 1]
    if (
      first?.kind !== "word" ||
      !/^(INSERT|REPLACE)$/i.test(first.text) ||
      into === -1 ||
      target === undefined
    ) {
      throw new SuppliedRowsError(`--rows: statement ${index + 1} is not an INSERT`)
    }
    const name = identifierName(target).toLowerCase()
    byTable.set(name, [...(byTable.get(name) ?? []), statement.text])
  }
  return byTable
}

function quote(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
