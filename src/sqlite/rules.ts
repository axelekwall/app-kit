/**
 * The migration check's rules that need no database: the folder's layout,
 * what a statement may say, and how a branch may change the history. The
 * replay rule runs on `node:sqlite` and lives in `/sqlite/node`.
 */

import { compareMigrationNames } from "./migrations.ts"
import { identifierName, tokenize, type Token } from "./sql.ts"

export type MigrationRule =
  | "layout"
  | "duplicate-prefix"
  | "foreign-keys-pragma"
  | "transaction-statement"
  | "statement-size"
  | "history"
  | "replay"
  | "untestable"

export interface MigrationProblem {
  readonly rule: MigrationRule
  /** The migration's name, or the entry in the folder, when the problem has one. */
  readonly migration: string | null
  readonly message: string
}

/** One entry of the migrations folder: a file, or a folder with the names of its files. */
export interface FolderEntry {
  readonly name: string
  /** The names of the files inside, or null when the entry is a file. */
  readonly files: readonly string[] | null
}

/** D1's limit on one statement's length, in bytes of UTF-8. */
export const MAX_STATEMENT_BYTES = 100_000

const PREFIX = /^(\d{14})_/

/**
 * Rules 1 and 2: every entry is a folder named `<14 digits>_<name>` holding
 * `migration.sql`, as `cf` applies them with `--pattern '<dir>/*\/migration.sql'`,
 * and no two folders share a prefix. Entries starting with `.` are ignored.
 */
export function checkLayout(entries: readonly FolderEntry[]): MigrationProblem[] {
  const problems: MigrationProblem[] = []
  const byPrefix = new Map<string, string[]>()
  for (const entry of entries.toSorted((a, b) => compareMigrationNames(a.name, b.name))) {
    if (entry.name.startsWith(".")) continue
    const problem = (message: string) =>
      problems.push({ rule: "layout", migration: entry.name, message })
    if (entry.files === null) {
      problem(`${entry.name} is a file; each migration is a folder holding migration.sql`)
      continue
    }
    if (!entry.files.includes("migration.sql")) problem(`${entry.name} has no migration.sql`)
    const prefix = PREFIX.exec(entry.name)?.[1]
    if (prefix === undefined) {
      problem(`${entry.name} does not start with a 14-digit timestamp and an underscore`)
      continue
    }
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), entry.name])
  }
  for (const [prefix, names] of byPrefix) {
    if (names.length < 2) continue
    problems.push({
      rule: "duplicate-prefix",
      migration: names[0] ?? null,
      message: `${names.join(" and ")} share the prefix ${prefix}, so their order falls to their names`,
    })
  }
  return problems
}

/**
 * Rules 3, 4 and 7 for one migration: no `PRAGMA foreign_keys` in any form,
 * no transaction statement of its own (a trigger's `BEGIN … END` is part of
 * its `CREATE TRIGGER`), and no statement over 100 KB.
 */
export function checkStatements(migration: {
  readonly name: string
  readonly sql: string
}): MigrationProblem[] {
  const problems: MigrationProblem[] = []
  const encoder = new TextEncoder()
  for (const [index, statement] of splitStatements(migration.sql).entries()) {
    const at = `statement ${index + 1}`
    const tokens = statement.tokens
    const first = tokens[0]?.kind === "word" ? tokens[0].text.toUpperCase() : undefined
    // PRAGMA foreign_keys …, or PRAGMA <schema>.foreign_keys …, quoted or not;
    // SQLite also takes the name as a string literal.
    const name = tokens[2]?.text === "." ? tokens[3] : tokens[1]
    const pragma =
      name?.kind === "string"
        ? name.text.slice(1, -1).replaceAll("''", "'")
        : name?.kind === "word" || name?.kind === "quoted"
          ? identifierName(name)
          : ""
    if (first === "PRAGMA" && pragma.toLowerCase() === "foreign_keys") {
      problems.push({
        rule: "foreign-keys-pragma",
        migration: migration.name,
        message: `${at} sets PRAGMA foreign_keys, which D1 ignores; rebuild the table with defer_foreign_keys or as a subtree instead`,
      })
    }
    if (first !== undefined && TRANSACTION_STATEMENTS.has(first)) {
      problems.push({
        rule: "transaction-statement",
        migration: migration.name,
        message: `${at} is ${first}; D1 runs each migration in its own transaction and refuses one inside it`,
      })
    }
    const bytes = encoder.encode(statement.text).length
    if (bytes > MAX_STATEMENT_BYTES) {
      problems.push({
        rule: "statement-size",
        migration: migration.name,
        message: `${at} is ${bytes} bytes, over D1's ${MAX_STATEMENT_BYTES}`,
      })
    }
  }
  return problems
}

const TRANSACTION_STATEMENTS = new Set([
  "BEGIN",
  "COMMIT",
  "END",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
])

/**
 * Rule 6: what a branch may do to the history on its base. A migration on the
 * base is never changed or removed, and a new one sorts after the newest on
 * the base, so a database that applied the base applies the branch in order.
 * With `squash`, the one change allowed is the squash itself: every base
 * migration removed and exactly one added.
 */
export function checkHistory(
  base: readonly { readonly name: string; readonly sql: string }[],
  head: readonly { readonly name: string; readonly sql: string }[],
  options: { readonly squash?: boolean } = {},
): MigrationProblem[] {
  const problem = (migration: string | null, message: string): MigrationProblem => ({
    rule: "history",
    migration,
    message,
  })
  const onBase = new Map(base.map((migration) => [migration.name, migration.sql]))
  const added = head.filter((migration) => !onBase.has(migration.name))
  if (options.squash === true) {
    const kept = head.filter((migration) => onBase.has(migration.name))
    if (kept.length > 0 || added.length !== 1) {
      return [
        problem(
          null,
          `a squash removes every migration on the base and adds one baseline; this branch keeps ${kept.length} and adds ${added.length}`,
        ),
      ]
    }
    return []
  }
  const problems: MigrationProblem[] = []
  const inHead = new Map(head.map((migration) => [migration.name, migration.sql]))
  for (const [name, sql] of onBase) {
    const now = inHead.get(name)
    if (now === undefined) {
      problems.push(
        problem(name, `${name} is on the base and removed here; an applied migration stays`),
      )
    } else if (now !== sql) {
      problems.push(
        problem(name, `${name} is on the base and changed here; add a new migration instead`),
      )
    }
  }
  const newest = base
    .map((migration) => migration.name)
    .toSorted(compareMigrationNames)
    .at(-1)
  if (newest !== undefined) {
    for (const migration of added) {
      if (compareMigrationNames(migration.name, newest) < 0) {
        problems.push(
          problem(
            migration.name,
            `${migration.name} sorts before ${newest}, the newest on the base, so a database that applied the base would apply it out of order; regenerate it with a newer timestamp`,
          ),
        )
      }
    }
  }
  return problems
}

export interface Statement {
  /** The statement as written, without its `;`, comments inside it included. */
  readonly text: string
  /** Its tokens, without comments and whitespace. */
  readonly tokens: readonly Token[]
}

/**
 * A migration's statements, split as SQLite splits them: at `;` outside
 * strings, quoted identifiers and comments, and not inside a `CREATE TRIGGER`
 * body, which ends at the `END` that closes its `BEGIN` (a `CASE … END` inside
 * it does not). Empty statements, such as the space between Drizzle Kit's
 * `--> statement-breakpoint` comments, are dropped.
 */
export function splitStatements(sql: string): Statement[] {
  const statements: Statement[] = []
  let current: Token[] = []
  let triggerBody = false
  let caseDepth = 0
  const finish = () => {
    const first = current[0]
    const last = current.at(-1)
    if (first !== undefined && last !== undefined) {
      statements.push({ text: sql.slice(first.start, last.end), tokens: current })
    }
    current = []
    triggerBody = false
    caseDepth = 0
  }
  for (const token of tokenize(sql)) {
    if (token.text === ";" && !triggerBody) {
      finish()
      continue
    }
    current.push(token)
    if (token.kind !== "word") continue
    const upper = token.text.toUpperCase()
    if (!triggerBody) {
      if (upper === "BEGIN" && isCreateTrigger(current)) triggerBody = true
    } else if (upper === "CASE") {
      caseDepth++
    } else if (upper === "END") {
      if (caseDepth > 0) caseDepth--
      else triggerBody = false
    }
  }
  finish()
  return statements
}

/** Whether a statement so far is `CREATE [TEMP | TEMPORARY] TRIGGER …`. */
function isCreateTrigger(tokens: readonly Token[]): boolean {
  const [create, second, third] = tokens.map((token) =>
    token.kind === "word" ? token.text.toUpperCase() : "",
  )
  return (
    create === "CREATE" &&
    (second === "TRIGGER" || ((second === "TEMP" || second === "TEMPORARY") && third === "TRIGGER"))
  )
}
