/**
 * The contract on `node:sqlite`, for the standalone build and Node tests.
 * Node only: a Worker imports `/sqlite/d1` instead.
 */

export { adoptBaseline, type Adoption } from "./adopt.ts"
export { nodeDatabase, type NodeDatabase, type NodeRunResult } from "./database.ts"
export { applyMigrations, readMigrations, type Migration } from "./migrations.ts"
export {
  BUSY_TIMEOUT_MS,
  describeRefusal,
  openDatabase,
  preMigrationCopies,
  PRE_MIGRATION_COPIES_KEPT,
  type DatabaseRefusal,
  type OpenedDatabase,
  type OpenOptions,
  type OpenResult,
} from "./open.ts"
export { checkPrimaryKeys, replayMigrations, type ReplayOptions } from "./replay.ts"
