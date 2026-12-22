/**
 * The database contract shared code holds, on D1 and on `node:sqlite`. Web
 * APIs and `drizzle-orm` only, so it bundles into a Worker; the adapters are
 * in `/sqlite/d1` and `/sqlite/node`.
 */

export type { AppDatabase } from "./database.ts"
export { ConstraintViolation, constraintViolationOf, type ConstraintKind } from "./constraint.ts"
export { changedRows, isStaleRevision, nextRevision } from "./guards.ts"
export { chunkRows, D1_LIMITS, MAX_BOUND_PARAMETERS } from "./limits.ts"
export { compareMigrationNames, migrationsBefore, MIGRATIONS_TABLE } from "./migrations.ts"
export {
  checkHistory,
  checkLayout,
  checkStatements,
  MAX_STATEMENT_BYTES,
  splitStatements,
  type FolderEntry,
  type MigrationProblem,
  type MigrationRule,
  type Statement,
} from "./rules.ts"
export { tokenize, type Token } from "./sql.ts"
