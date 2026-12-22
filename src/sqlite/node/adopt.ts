import { DatabaseSync } from "node:sqlite"

import { MIGRATIONS_TABLE } from "../migrations.ts"
import { CREATE_MIGRATIONS_TABLE, type Migration } from "./migrations.ts"
import {
  appTables,
  describeSchema,
  DRIZZLE_JOURNAL_TABLE,
  firstSchemaDifference,
  keyDifferences,
} from "./schema.ts"

/** The baseline migration itself fails on an empty database. */
export class BaselineError extends Error {
  constructor(name: string, cause: unknown) {
    super(`The baseline ${name} fails on an empty database`, { cause })
  }
}

export type Adoption =
  /** The baseline is recorded as applied and Drizzle's journal is gone. */
  | {
      readonly kind: "adopted"
      readonly baseline: string
      /**
       * Primary-key columns that can hold NULL on one side only, one sentence
       * each. Reported rather than refused: Drizzle Kit 0.x wrote NOT NULL on
       * a text key and 1.0 leaves it off, so most files from before a squash differ.
       */
      readonly keyDifferences: readonly string[]
    }
  /** The file already has `d1_migrations`, or holds no tables: nothing to adopt. */
  | { readonly kind: "not-needed" }
  /** The file's schema is not the baseline's. Nothing was changed. */
  | { readonly kind: "different"; readonly difference: string }

/**
 * Whether a file is one `adoptBaseline` would adopt: it has tables and no
 * `d1_migrations`.
 */
export function needsAdoption(file: DatabaseSync): boolean {
  const tracked = file
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(MIGRATIONS_TABLE)
  return tracked === undefined && appTables(file).length > 0
}

/**
 * The first difference between the file's schema and the one `baseline`
 * creates in an empty database, or null when they are the same. Only reads
 * the file.
 */
export function baselineDifference(file: DatabaseSync, baseline: Migration): string | null {
  return withBaseline(baseline, (expected) =>
    firstSchemaDifference(describeSchema(file), describeSchema(expected)),
  )
}

/** Runs `compare` on an in-memory database holding only what `baseline` creates. */
function withBaseline<T>(baseline: Migration, compare: (expected: DatabaseSync) => T): T {
  const expected = new DatabaseSync(":memory:")
  try {
    try {
      expected.exec(baseline.sql)
    } catch (error) {
      throw new BaselineError(baseline.name, error)
    }
    return compare(expected)
  } finally {
    expected.close()
  }
}

/**
 * Moves a file built by the migrations before a squash onto the squashed
 * history: when the file has tables, no `d1_migrations`, and exactly the
 * schema `baseline` creates, records `baseline` as applied in a new
 * `d1_migrations` and drops `__drizzle_migrations`, in one transaction.
 * Later migrations then apply as pending. A file whose schema differs is
 * left as it was, with the first difference; it has not applied every
 * migration before the squash, or was changed by hand.
 */
export function adoptBaseline(file: DatabaseSync, baseline: Migration): Adoption {
  file.exec("BEGIN IMMEDIATE")
  try {
    if (!needsAdoption(file)) {
      file.exec("COMMIT")
      return { kind: "not-needed" }
    }
    const difference = baselineDifference(file, baseline)
    if (difference !== null) {
      file.exec("COMMIT")
      return { kind: "different", difference }
    }
    const keys = withBaseline(baseline, (expected) => keyDifferences(file, expected))
    file.exec(CREATE_MIGRATIONS_TABLE)
    file.prepare(`INSERT INTO "${MIGRATIONS_TABLE}" (name) VALUES (?)`).run(baseline.name)
    file.exec(`DROP TABLE IF EXISTS "${DRIZZLE_JOURNAL_TABLE}"`)
    file.exec("COMMIT")
    return { kind: "adopted", baseline: baseline.name, keyDifferences: keys }
  } catch (error) {
    if (file.isTransaction) file.exec("ROLLBACK")
    throw error
  }
}
