import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import type { DatabaseSync } from "node:sqlite"

import { compareMigrationNames, MIGRATIONS_TABLE } from "../migrations.ts"

export interface Migration {
  /** The name `cf` records: the path relative to the folder, `20261201154432_init/migration.sql`. */
  readonly name: string
  readonly sql: string
}

/**
 * Every `<dir>/<folder>/migration.sql`, in the order `cf` applies them, as
 * `cf d1 migrations apply --pattern '<dir>/*\/migration.sql'` finds them.
 */
export function readMigrations(dir: string): Migration[] {
  return (
    readdirSync(dir, { withFileTypes: true })
      // cf's `<dir>/*/migration.sql` skips hidden folders.
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => `${entry.name}/migration.sql`)
      .filter((name) => statSync(join(dir, name), { throwIfNoEntry: false })?.isFile() === true)
      .toSorted(compareMigrationNames)
      .map((name) => ({ name, sql: readFileSync(join(dir, name), "utf8") }))
  )
}

/** The table exactly as `cf` and `applyD1Migrations` create it. */
export const CREATE_MIGRATIONS_TABLE: string = `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}"(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`

/**
 * Applies the migrations `d1_migrations` does not name, in `cf`'s order and as
 * D1 would: foreign keys on, and each migration in its own transaction
 * together with its row. Pending is read again inside each transaction, so two
 * processes cannot apply the same migration.
 *
 * A migration is rolled back when `PRAGMA foreign_key_check` reports a
 * violation that was not there before it. D1 would commit it, and
 * `defer_foreign_keys = off` discards violations silently, so this is where a
 * Node test finds a broken rebuild. Violations are counted per foreign key,
 * so ones already in the file do not block later migrations, even through a
 * rebuild that renumbers their rows; a migration that removes one broken
 * reference and adds another under the same key passes.
 *
 * Returns the names applied.
 */
export function applyMigrations(file: DatabaseSync, migrations: readonly Migration[]): string[] {
  return applyPending(file, migrations, () => {})
}

/**
 * `applyMigrations`, with `check` run first inside each migration's
 * transaction, where nothing else can write. `openDatabase` refuses a newer
 * schema there.
 */
export function applyPending(
  file: DatabaseSync,
  migrations: readonly Migration[],
  check: () => void,
): string[] {
  // Outside a transaction: inside one, SQLite ignores the pragma.
  file.exec("PRAGMA foreign_keys = ON")
  file.exec(CREATE_MIGRATIONS_TABLE)
  const isApplied = file.prepare(`SELECT 1 FROM "${MIGRATIONS_TABLE}" WHERE name = ?`)
  const record = file.prepare(`INSERT INTO "${MIGRATIONS_TABLE}" (name) VALUES (?)`)
  const applied: string[] = []
  for (const migration of migrations.toSorted((a, b) => compareMigrationNames(a.name, b.name))) {
    file.exec("BEGIN IMMEDIATE")
    try {
      check()
      if (isApplied.get(migration.name)) {
        file.exec("COMMIT")
        continue
      }
      const before = foreignKeyViolations(file)
      file.exec(migration.sql)
      record.run(migration.name)
      const added = [...foreignKeyViolations(file)]
        .filter(([key, count]) => count > (before.get(key) ?? 0))
        .map(([key, count]) => `${key}: ${count - (before.get(key) ?? 0)} more`)
      if (added.length > 0) {
        throw new Error(
          `${migration.name} leaves broken foreign key references, rolled back: ${added.join("; ")}`,
        )
      }
      file.exec("COMMIT")
      applied.push(migration.name)
    } catch (error) {
      if (file.isTransaction) file.exec("ROLLBACK")
      throw error
    }
  }
  return applied
}

/**
 * How many rows `PRAGMA foreign_key_check` reports for each foreign key. Counted
 * per key rather than listed per row, since a table rebuild renumbers rowids.
 */
export function foreignKeyViolations(file: DatabaseSync): Map<string, number> {
  const counts = new Map<string, number>()
  for (const row of file.prepare("PRAGMA foreign_key_check").all()) {
    const key = `${String(row.table)} → ${String(row.parent)} (key ${String(row.fkid)})`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}
