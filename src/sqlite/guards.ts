import { getColumnTable, getTableName, sql, type SQL } from "drizzle-orm"
import type { SQLiteColumn } from "drizzle-orm/sqlite-core"

import type { ConstraintViolation } from "./constraint.ts"

/**
 * `CASE WHEN column = expected THEN column + 1 END`, for the `set` of an update
 * on a NOT NULL revision column. A stale `expected` sets NULL, the not-null
 * constraint fails, and the whole batch rolls back. An update that matches no
 * row changes nothing, so a batch that may create the row starts with
 * `INSERT … ON CONFLICT DO NOTHING`.
 */
export function nextRevision(column: SQLiteColumn, expected: number): SQL {
  return sql`CASE WHEN ${column} = ${expected} THEN ${column} + 1 END`
}

/**
 * Whether a violation is the not-null failure `nextRevision` causes on
 * `column`. It only means "stale" when `nextRevision` is that column's sole
 * writer in the batch.
 */
export function isStaleRevision(violation: ConstraintViolation, column: SQLiteColumn): boolean {
  return (
    violation.kind === "not-null" &&
    violation.target === `${getTableName(getColumnTable(column))}.${column.name}`
  )
}

/**
 * The number of rows a `run()` changed, from D1's result (`meta.changes`) or
 * the Node adapter's (`changes`).
 */
export function changedRows(result: unknown): number {
  if (typeof result === "object" && result !== null) {
    const meta = (result as { meta?: unknown }).meta
    const changes =
      typeof meta === "object" && meta !== null
        ? (meta as { changes?: unknown }).changes
        : (result as { changes?: unknown }).changes
    if (typeof changes === "number") return changes
    if (typeof changes === "bigint") return Number(changes)
  }
  throw new TypeError("changedRows: not the result of a run()")
}
