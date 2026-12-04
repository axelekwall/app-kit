/**
 * What `applyMigrations` records for a folder, read on Node for the workerd
 * test that holds the plugin's `applyD1Migrations` to the same bookkeeping.
 */

import { DatabaseSync } from "node:sqlite"

import { applyMigrations, readMigrations } from "../../src/sqlite/node/migrations.ts"

// A type rather than an interface, so it fits Miniflare's JSON bindings.
export type Bookkeeping = {
  readonly names: string[]
  /** The bookkeeping table's columns, as `PRAGMA table_info` reports them. */
  readonly columns: Record<string, string | number | null>[]
}

export function migrationsBookkeeping(dir: string): Bookkeeping {
  const file = new DatabaseSync(":memory:")
  try {
    applyMigrations(file, readMigrations(dir))
    return {
      names: file
        .prepare("SELECT name FROM d1_migrations ORDER BY id")
        .all()
        .map((row) => String(row.name)),
      columns: file
        .prepare("PRAGMA table_info(d1_migrations)")
        .all()
        .map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              typeof value === "string" || value === null ? value : Number(value),
            ]),
          ),
        ),
    }
  } finally {
    file.close()
  }
}
