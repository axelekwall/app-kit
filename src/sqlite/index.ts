/**
 * The database contract shared code holds, on D1 and on `node:sqlite`. Web
 * APIs and `drizzle-orm` only, so it bundles into a Worker; the adapters are
 * in `/sqlite/d1` and `/sqlite/node`.
 */

export type { AppDatabase } from "./database.ts"
export { ConstraintViolation, constraintViolationOf, type ConstraintKind } from "./constraint.ts"
export { changedRows, isStaleRevision, nextRevision } from "./guards.ts"
export { chunkRows, MAX_BOUND_PARAMETERS } from "./limits.ts"
export { compareMigrationNames, MIGRATIONS_TABLE } from "./migrations.ts"
