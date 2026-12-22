/**
 * The one way a standalone build opens its database file. The server, an
 * app's commands and its tests all come through here, so every process that
 * opens the file gets the same guarantees:
 *
 * 1. A file this build cannot run on is refused, and nothing in it is
 *    changed: one whose `d1_migrations` names a migration this build does not
 *    ship (a newer version wrote it), one SQLite cannot read, or one with
 *    tables and no `d1_migrations` whose schema is not the baseline's.
 * 2. When migrations are pending, or a file is adopted, and it holds data, it
 *    is first copied beside itself with `VACUUM INTO`. The newest few copies
 *    are kept, and older ones deleted: only copies named as this function
 *    names them, before one of the migrations it was given.
 * 3. A file built by the migrations before a squash is adopted
 *    (`adoptBaseline`).
 * 4. The pending migrations are applied with foreign keys on, as on D1.
 * 5. The pragmas are set: the journal mode, a busy timeout,
 *    `synchronous = NORMAL`, foreign keys on.
 *
 * The inspection in step 1 runs on a read-only connection that is closed
 * before anything opens the file for writing, which is what makes "nothing
 * changed" a guarantee: even setting the journal mode rewrites a file.
 *
 * `legacy_alter_table` is turned off before migrating. It is SQLite's
 * default, but some builds turn it on, and then renaming a table leaves
 * table-qualified references in its CHECK constraints on the old name, which
 * breaks every table rebuild Drizzle Kit writes.
 */

import { randomUUID } from "node:crypto"
import { existsSync, linkSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { basename, dirname, extname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import type { Logger } from "drizzle-orm"
import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"

import { compareMigrationNames, MIGRATIONS_TABLE } from "../migrations.ts"
import { adoptBaseline, BaselineError, baselineDifference, needsAdoption } from "./adopt.ts"
import { nodeDatabase, type NodeDatabase } from "./database.ts"
import { applyPending, type Migration } from "./migrations.ts"
import { appTables } from "./schema.ts"

export const BUSY_TIMEOUT_MS = 5_000

/** How many pre-migration copies are kept beside the file, unless the app says otherwise. */
export const PRE_MIGRATION_COPIES_KEPT = 3

export type DatabaseRefusal =
  | { readonly kind: "absent"; readonly path: string }
  | { readonly kind: "unreadable"; readonly path: string; readonly detail: string }
  | {
      readonly kind: "newer-schema"
      readonly path: string
      /** The first applied migration this build does not ship. */
      readonly unknown: string
      readonly newestKnown: string
    }
  | {
      readonly kind: "not-adoptable"
      readonly path: string
      /** `different`: the schema is not the baseline's; `no-baseline`: no migrations ship. */
      readonly reason: "different" | "no-baseline"
      readonly detail: string
    }

export interface OpenOptions<R extends AnyRelations = EmptyRelations> {
  /** Create the file when absent. A command that only reads says no. */
  readonly create: boolean
  /**
   * The migrations to hold the file against, in any order. The first in
   * `cf`'s order is the baseline a pre-squash file is adopted onto.
   */
  readonly migrations: readonly Migration[]
  /** WAL by default; `delete` for SQLite's rollback journal. */
  readonly journalMode?: "wal" | "delete"
  /**
   * How many pre-migration copies to keep; older ones are deleted. Only names
   * this function writes count: `<stem>.before-<migration folder>-<13-digit ms><ext>`,
   * for a folder in `migrations`.
   */
  readonly copiesKept?: number
  /** Milliseconds since the epoch, for naming the pre-migration copy. */
  readonly now?: () => number
  /** Runs between the inspection and the migration. Tests use it to stage a concurrent open. */
  readonly beforeMigrating?: () => void
  readonly relations?: R
  readonly logger?: Logger
}

export interface OpenedDatabase<R extends AnyRelations = EmptyRelations> {
  readonly db: NodeDatabase<R>
  readonly path: string
  /** Migrations applied by this open, in order. */
  readonly applied: readonly string[]
  /** The baseline this open adopted the file onto, if it did. */
  readonly adopted: string | null
  /**
   * What the adoption found and did not refuse, one sentence each: primary
   * keys that can hold NULL in only one of the file and the baseline. The app
   * logs them.
   */
  readonly warnings: readonly string[]
  /** Where the pre-migration copy went, if one was taken. */
  readonly backup: string | null
}

export type OpenResult<R extends AnyRelations = EmptyRelations> =
  | { readonly ok: true; readonly value: OpenedDatabase<R> }
  | { readonly ok: false; readonly refusal: DatabaseRefusal }

export function openDatabase<R extends AnyRelations = EmptyRelations>(
  path: string,
  options: OpenOptions<R>,
): OpenResult<R> {
  const known = options.migrations.toSorted((a, b) => compareMigrationNames(a.name, b.name))
  const existed = existsSync(path)
  if (!existed && !options.create) return { ok: false, refusal: { kind: "absent", path } }

  let backup: string | null = null
  if (existed) {
    const inspected = inspect(path, known)
    if (!inspected.ok) return inspected
    if (inspected.changes !== null && inspected.holdsData) {
      backup = copyBeside(path, inspected.changes, known, options.now ?? Date.now)
    }
  }

  options.beforeMigrating?.()
  mkdirSync(dirname(path), { recursive: true })
  const file = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS })
  try {
    // Refusals first, so one found here leaves the file as the inspection saw it.
    underLock(file, () => {
      const refusal = newerSchema(path, appliedNames(file), known)
      if (refusal !== null) throw new RefusedWhileMigrating(refusal)
    })
    let adopted: string | null = null
    let warnings: readonly string[] = []
    const baseline = known[0]
    if (baseline !== undefined) {
      const adoption = adoptBaseline(file, baseline)
      if (adoption.kind === "different") {
        throw new RefusedWhileMigrating(notAdoptable(path, adoption.difference))
      }
      if (adoption.kind === "adopted") {
        adopted = adoption.baseline
        warnings = adoption.keyDifferences
      }
    } else if (needsAdoption(file)) {
      throw new RefusedWhileMigrating(notAdoptable(path, null))
    }
    file.exec("PRAGMA legacy_alter_table = OFF")
    const wanted = options.journalMode ?? "wal"
    const mode = file.prepare(`PRAGMA journal_mode = ${wanted.toUpperCase()}`).get()
    if (mode?.journal_mode !== wanted) {
      throw new Error(
        `Could not switch ${path} to ${wanted}; it is in ${String(mode?.journal_mode)} mode.`,
      )
    }
    const applied = applyPending(file, known, () => {
      const refusal = newerSchema(path, appliedNames(file), known)
      if (refusal !== null) throw new RefusedWhileMigrating(refusal)
    })
    // Only once the migrations are in, so a crash loop on a failing one keeps the copy from before the release.
    if (backup !== null) {
      pruneCopies(path, known, options.copiesKept ?? PRE_MIGRATION_COPIES_KEPT)
      if (!existsSync(backup)) backup = null
    }
    file.exec("PRAGMA synchronous = NORMAL")
    file.exec("PRAGMA foreign_keys = ON")
    const config = {
      ...(options.relations ? { relations: options.relations } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    }
    return {
      ok: true,
      value: { db: nodeDatabase<R>(file, config), path, applied, adopted, warnings, backup },
    }
  } catch (problem) {
    file.close()
    if (problem instanceof RefusedWhileMigrating) return { ok: false, refusal: problem.refusal }
    throw problem
  }
}

function notAdoptable(path: string, difference: string | null): DatabaseRefusal {
  return difference === null
    ? {
        kind: "not-adoptable",
        path,
        reason: "no-baseline",
        detail: "it has tables and no d1_migrations, and this build ships no migrations",
      }
    : { kind: "not-adoptable", path, reason: "different", detail: difference }
}

/** Runs `check` inside BEGIN IMMEDIATE, where no other connection can write. */
function underLock(file: DatabaseSync, check: () => void): void {
  file.exec("BEGIN IMMEDIATE")
  try {
    check()
    file.exec("COMMIT")
  } catch (error) {
    if (file.isTransaction) file.exec("ROLLBACK")
    throw error
  }
}

/** A refusal found on the writing connection, after the file was inspected. */
class RefusedWhileMigrating extends Error {
  readonly refusal: DatabaseRefusal
  constructor(refusal: DatabaseRefusal) {
    super(refusal.kind)
    this.refusal = refusal
  }
}

type Inspection =
  | {
      readonly ok: true
      /** The first migration this open would apply or adopt, or null when it changes nothing. */
      readonly changes: string | null
      readonly holdsData: boolean
    }
  | { readonly ok: false; readonly refusal: DatabaseRefusal }

function inspect(path: string, known: readonly Migration[]): Inspection {
  let file: DatabaseSync
  try {
    file = openForReading(path)
  } catch (problem) {
    return { ok: false, refusal: { kind: "unreadable", path, detail: messageOf(problem) } }
  }
  try {
    let changes: string | null
    if (needsAdoption(file)) {
      const baseline = known[0]
      if (baseline === undefined) return { ok: false, refusal: notAdoptable(path, null) }
      const difference = baselineDifference(file, baseline)
      if (difference !== null) return { ok: false, refusal: notAdoptable(path, difference) }
      changes = baseline.name
    } else {
      const applied = appliedNames(file)
      const refusal = newerSchema(path, applied, known)
      if (refusal !== null) return { ok: false, refusal }
      changes = known.find((migration) => !applied.includes(migration.name))?.name ?? null
    }
    return { ok: true, changes, holdsData: holdsData(file) }
  } catch (problem) {
    // The build's own baseline failing is the build's problem, not the file's.
    if (problem instanceof BaselineError) throw problem
    return { ok: false, refusal: { kind: "unreadable", path, detail: messageOf(problem) } }
  } finally {
    file.close()
  }
}

/**
 * Read-only where SQLite allows it. A WAL file closed cleanly has no `-shm`
 * file, and a read-only open of it can fail; a read-write connection then
 * changes nothing, because there is nothing to checkpoint.
 */
function openForReading(path: string): DatabaseSync {
  try {
    const readonly = new DatabaseSync(path, { readOnly: true, timeout: BUSY_TIMEOUT_MS })
    try {
      readonly.prepare("SELECT count(*) FROM sqlite_master").get()
      return readonly
    } catch (problem) {
      readonly.close()
      throw problem
    }
  } catch {
    const readwrite = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS })
    readwrite.prepare("SELECT count(*) FROM sqlite_master").get()
    return readwrite
  }
}

/** The names in `d1_migrations`, or none when the file has no such table. */
function appliedNames(file: DatabaseSync): string[] {
  const exists = file
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(MIGRATIONS_TABLE)
  if (exists === undefined) return []
  return file
    .prepare(`SELECT name FROM "${MIGRATIONS_TABLE}" ORDER BY id`)
    .all()
    .map((row) => String(row.name))
}

function newerSchema(
  path: string,
  applied: readonly string[],
  known: readonly Migration[],
): DatabaseRefusal | null {
  const names = new Set(known.map((migration) => migration.name))
  const unknown = applied.find((name) => !names.has(name))
  if (unknown === undefined) return null
  return { kind: "newer-schema", path, unknown, newestKnown: known.at(-1)?.name ?? "none" }
}

/** Whether any of the app's tables has a row. */
function holdsData(file: DatabaseSync): boolean {
  return appTables(file).some(
    (name) =>
      file.prepare(`SELECT 1 FROM "${name.replaceAll('"', '""')}" LIMIT 1`).get() !== undefined,
  )
}

/**
 * `app.sqlite` is copied to `app.before-<migration folder>-<ms>.sqlite`, with
 * SQLite's own `VACUUM INTO`, which gives a consistent copy even with a hot
 * WAL. Older copies beyond the kept number are removed afterwards.
 */
function copyBeside(
  path: string,
  migration: string,
  known: readonly Migration[],
  now: () => number,
): string {
  const extension = extname(path)
  const stem = basename(path, extension)
  const folder = folderOf(migration)
  // An earlier open failed on this migration and rolled it back, so its copy still holds the file.
  const earlier = preMigrationCopies(path, known).find(
    (copy) => copyName(basename(copy), `${stem}.before-`, extension)?.folder === folder,
  )
  if (earlier !== undefined) return earlier
  // Clamped, so an injected clock below zero still names a copy the match recognises.
  const stamp = String(Math.max(0, Math.trunc(now()))).padStart(STAMP_DIGITS, "0")
  const target = join(dirname(path), `${stem}.before-${folder}-${stamp}${extension}`)
  // Written under a name of its own and linked into place once complete: a failed
  // VACUUM INTO can leave a partial file behind, which must not pass for the copy.
  const partial = `${target}.partial-${process.pid}-${randomUUID()}.tmp`
  const file = openForReading(path)
  try {
    file.prepare("VACUUM INTO ?").run(partial)
    try {
      linkSync(partial, target)
    } catch (problem) {
      // Another process opening at the same moment linked its complete copy first.
      if ((problem as NodeJS.ErrnoException).code !== "EEXIST") throw problem
    }
  } finally {
    file.close()
    rmSync(partial, { force: true })
  }
  return target
}

/** Milliseconds since the epoch have 13 digits until the year 2286. */
const STAMP_DIGITS = 13

function folderOf(migration: string): string {
  return migration.split("/")[0] ?? migration
}

/**
 * The pre-migration copies of `path`, newest first: only the names
 * `openDatabase` writes, `<stem>.before-<folder>-<13-digit ms><extension>`.
 * With `migrations`, only copies taken before one of them, which is what
 * `openDatabase` prunes, so a file of the app's own with a similar name, such
 * as `app.before-reset-2.sqlite`, is never counted or deleted.
 */
export function preMigrationCopies(path: string, migrations?: readonly Migration[]): string[] {
  const extension = extname(path)
  const prefix = `${basename(path, extension)}.before-`
  const folders =
    migrations === undefined
      ? null
      : new Set(migrations.map((migration) => folderOf(migration.name)))
  const copies: { name: string; stamp: number }[] = []
  for (const name of readdirSync(dirname(path))) {
    const copy = copyName(name, prefix, extension)
    if (copy === null || (folders !== null && !folders.has(copy.folder))) continue
    copies.push({ name, stamp: copy.stamp })
  }
  return copies.toSorted((a, b) => b.stamp - a.stamp).map((copy) => join(dirname(path), copy.name))
}

/** The folder and stamp of a name `copyBeside` writes, or null for any other name. */
function copyName(
  name: string,
  prefix: string,
  extension: string,
): { folder: string; stamp: number } | null {
  if (!name.startsWith(prefix) || !name.endsWith(extension)) return null
  const match = /^(.+)-(\d{13})$/.exec(name.slice(prefix.length, name.length - extension.length))
  if (match?.[1] === undefined || match[2] === undefined) return null
  return { folder: match[1], stamp: Number(match[2]) }
}

/** Deletes the copies of `path` taken before one of `known`, beyond the newest `kept`. */
function pruneCopies(path: string, known: readonly Migration[], kept: number): void {
  for (const old of preMigrationCopies(path, known).slice(kept)) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${old}${suffix}`, { force: true })
  }
}

function messageOf(problem: unknown): string {
  return problem instanceof Error ? problem.message : String(problem)
}

/** What an operator reads when a database cannot be opened: the file, the problem, a next step. */
export function describeRefusal(refusal: DatabaseRefusal): string {
  switch (refusal.kind) {
    case "absent":
      return `No database at ${refusal.path}. Nothing was created. Check the configured data directory, or create the database.`
    case "unreadable":
      return `${refusal.path} is not a database this app can read: ${refusal.detail}. Nothing was changed. Check the configured data directory.`
    case "newer-schema":
      return `${refusal.path} was written by a newer version: it has applied ${refusal.unknown}, which this version does not ship (its newest is ${refusal.newestKnown}). Nothing was changed. Run a version that knows this database, or restore a copy taken before the upgrade.`
    case "not-adoptable":
      return refusal.reason === "no-baseline"
        ? `${refusal.path} has tables but no d1_migrations, and this version ships no migrations to adopt it onto. Nothing was changed. Check the configured data directory.`
        : `${refusal.path} has tables but no d1_migrations, and its schema is not this version's baseline: ${refusal.detail}. Nothing was changed. Run the last release before the migrations were squashed on it first, then this one.`
  }
}
