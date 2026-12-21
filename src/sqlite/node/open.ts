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
 * 5. The pragmas are set: the journal mode, a busy timeout, `synchronous`,
 *    foreign keys on.
 * 6. A file that goes away while it is being opened is not created again in
 *    its place, unless the caller creates files and it went after the
 *    inspection.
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
import {
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { basename, dirname, extname, join } from "node:path"
import { DatabaseSync, type DatabaseLimits } from "node:sqlite"
import { pathToFileURL } from "node:url"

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
  /** Another connection has the file, so it could not be read, locked or switched to the journal mode. */
  | { readonly kind: "locked"; readonly path: string; readonly detail: string }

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
   * How much of a commit is on disk when it returns. By default `normal` with
   * WAL and `full` with `delete`. A power loss can undo the last commits under
   * `normal`, and the very last one under `full` with `delete`, when the
   * removal of the journal had not reached the disk; `extra` waits for that
   * too. The file stays intact in WAL, and with `full` or `extra`.
   */
  readonly synchronous?: "normal" | "full" | "extra"
  /**
   * SQLite limits for the returned connection, such as `D1_LIMITS`. Set after
   * the migrations, which are not held to them.
   */
  readonly limits?: Partial<DatabaseLimits>
  /**
   * How many pre-migration copies to keep; older ones are deleted. Only names
   * this function writes count: `<stem>.before-<migration folder>-<13-digit ms><ext>`,
   * for a folder in `migrations`.
   */
  readonly copiesKept?: number
  /** Milliseconds since the epoch, for naming the pre-migration copy. */
  readonly now?: () => number
  /** Runs between finding the file and inspecting it. Tests use it to take the file away. */
  readonly beforeInspecting?: () => void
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
    options.beforeInspecting?.()
    const inspected = inspect(path, known)
    if (!inspected.ok) return inspected
    if (inspected.changes !== null && inspected.holdsData) {
      try {
        backup = copyBeside(path, inspected.changes, known, options.now ?? Date.now)
      } catch (problem) {
        const refusal = absentOrLocked(path, problem)
        if (refusal !== null) return { ok: false, refusal }
        throw problem
      }
    }
  }

  options.beforeMigrating?.()
  let file: DatabaseSync
  if (options.create) {
    mkdirSync(dirname(path), { recursive: true })
    file = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS })
  } else {
    try {
      file = openExisting(path)
    } catch (problem) {
      const refusal = absentOrLocked(path, problem)
      if (refusal !== null) return { ok: false, refusal }
      throw problem
    }
  }
  let migrating = false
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
    switchJournal(file, path, wanted)
    migrating = true
    const applied = applyPending(file, known, () => {
      const refusal = newerSchema(path, appliedNames(file), known)
      if (refusal !== null) throw new RefusedWhileMigrating(refusal)
    })
    // Only once the migrations are in, so a crash loop on a failing one keeps the copy from before the release.
    if (backup !== null) {
      pruneCopies(path, known, options.copiesKept ?? PRE_MIGRATION_COPIES_KEPT)
      if (!existsSync(backup)) backup = null
    }
    const synchronous = options.synchronous ?? (wanted === "wal" ? "normal" : "full")
    file.exec(`PRAGMA synchronous = ${synchronous.toUpperCase()}`)
    file.exec("PRAGMA foreign_keys = ON")
    const config = {
      ...(options.relations ? { relations: options.relations } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
      ...(options.limits ? { limits: options.limits } : {}),
    }
    return {
      ok: true,
      value: { db: nodeDatabase<R>(file, config), path, applied, adopted, warnings, backup },
    }
  } catch (problem) {
    file.close()
    if (problem instanceof RefusedWhileMigrating) return { ok: false, refusal: problem.refusal }
    // Once migrating, some migrations may be in, which a refusal would not say.
    const refusal = migrating ? null : absentOrLocked(path, problem)
    if (refusal !== null) return { ok: false, refusal }
    throw problem
  }
}

/**
 * Sets the journal mode. Leaving WAL, or entering it, needs the file to
 * itself: SQLite answers with an error, or by staying in WAL.
 */
function switchJournal(file: DatabaseSync, path: string, wanted: "wal" | "delete"): void {
  let mode: unknown
  try {
    mode = file.prepare(`PRAGMA journal_mode = ${wanted.toUpperCase()}`).get()?.journal_mode
  } catch (problem) {
    if (!isBusy(problem)) throw problem
    throw new RefusedWhileMigrating(locked(path, `it could not be switched to ${wanted} mode`))
  }
  if (mode === wanted) return
  if (mode === "wal") {
    throw new RefusedWhileMigrating(
      locked(path, `it could not be switched to ${wanted} mode and is still in wal mode`),
    )
  }
  // Not a lock: a file system without shared memory cannot do WAL, for one.
  throw new Error(`Could not switch ${path} to ${wanted}; it is in ${String(mode)} mode.`)
}

function locked(path: string, detail: string): DatabaseRefusal {
  return { kind: "locked", path, detail }
}

/** SQLite's primary result code of an error, without the extended part. */
function resultCode(problem: unknown): number | null {
  const errcode = (problem as { errcode?: unknown } | null)?.errcode
  return typeof errcode === "number" ? errcode & 0xff : null
}

/** SQLITE_BUSY: another connection holds a lock. */
function isBusy(problem: unknown): boolean {
  return resultCode(problem) === 5
}

const SQLITE_CANTOPEN = 14

/** The refusal for a file that went away or is locked, or null for any other problem. */
function absentOrLocked(path: string, problem: unknown): DatabaseRefusal | null {
  if (isBusy(problem)) return locked(path, messageOf(problem))
  const missing =
    resultCode(problem) === SQLITE_CANTOPEN || (problem as NodeJS.ErrnoException).code === "ENOENT"
  return missing && !existsSync(path) ? { kind: "absent", path } : null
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
    return { ok: false, refusal: absentOrLocked(path, problem) ?? unreadable(path, problem) }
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
    return { ok: false, refusal: absentOrLocked(path, problem) ?? unreadable(path, problem) }
  } finally {
    file.close()
  }
}

function unreadable(path: string, problem: unknown): DatabaseRefusal {
  return { kind: "unreadable", path, detail: messageOf(problem) }
}

/**
 * A read-write connection to a file that is there: `mode=rw` never creates one.
 * The real path, since a URL drops `..` before a symlink in front of it is
 * followed, and would name another file than `path` does.
 */
function openExisting(path: string): DatabaseSync {
  const url = pathToFileURL(realpathSync.native(path))
  url.searchParams.set("mode", "rw")
  return new DatabaseSync(url, { timeout: BUSY_TIMEOUT_MS })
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
  } catch (problem) {
    // A lock is not what a read-write connection gets around: it would only wait again.
    if (isBusy(problem)) throw problem
    const readwrite = openExisting(path)
    try {
      readwrite.prepare("SELECT count(*) FROM sqlite_master").get()
      return readwrite
    } catch (problem) {
      readwrite.close()
      throw problem
    }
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
  const copies = preMigrationCopies(path, known)
  const earlier = copies.find(
    (copy) => copyName(basename(copy), `${stem}.before-`, extension)?.folder === folder,
  )
  // Later than every other copy, whatever the clock says, since pruning keeps the newest.
  // Clamped, so an injected clock below zero still names a copy the match recognises.
  const newest = copyName(basename(copies[0] ?? ""), `${stem}.before-`, extension)?.stamp ?? -1
  const stamp = Math.max(0, Math.trunc(now()), newest + 1)
  const named = (at: number) =>
    join(
      dirname(path),
      `${stem}.before-${folder}-${String(at).padStart(STAMP_DIGITS, "0")}${extension}`,
    )
  // Written under a name of its own and linked into place once complete: a failed
  // VACUUM INTO can leave a partial file behind, which must not pass for the copy.
  const partial = `${named(stamp)}.partial-${process.pid}-${randomUUID()}.tmp`
  const file = openForReading(path)
  try {
    file.prepare("VACUUM INTO ?").run(partial)
    // An earlier open failed or was refused before it migrated, and nothing was written since.
    if (earlier !== undefined && sameBytes(earlier, partial)) return earlier
    for (let at = stamp; ; at++) {
      const target = named(at)
      try {
        linkSync(partial, target)
        return target
      } catch (problem) {
        if ((problem as NodeJS.ErrnoException).code !== "EEXIST") throw problem
        // Another open at the same moment linked its complete copy first.
        if (sameBytes(target, partial)) return target
      }
    }
  } finally {
    file.close()
    rmSync(partial, { force: true })
  }
}

/** Whether two files hold the same bytes: `VACUUM INTO` writes the same ones for the same content. */
function sameBytes(one: string, other: string): boolean {
  const files: number[] = []
  try {
    files.push(openSync(one, "r"))
    files.push(openSync(other, "r"))
    const [a = -1, b = -1] = files
    if (fstatSync(a).size !== fstatSync(b).size) return false
    const left = Buffer.alloc(1 << 20)
    const right = Buffer.alloc(1 << 20)
    for (;;) {
      const read = readSync(a, left)
      if (readSync(b, right) !== read || !left.equals(right)) return false
      if (read === 0) return true
    }
  } catch (problem) {
    // Another process pruned the earlier copy in between.
    if ((problem as NodeJS.ErrnoException).code === "ENOENT") return false
    throw problem
  } finally {
    for (const file of files) closeSync(file)
  }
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
    case "locked":
      return `${refusal.path} is in use: ${refusal.detail}. No migration was applied. Close whatever else has the file open, then open it again.`
    case "not-adoptable":
      return refusal.reason === "no-baseline"
        ? `${refusal.path} has tables but no d1_migrations, and this version ships no migrations to adopt it onto. Nothing was changed. Check the configured data directory.`
        : `${refusal.path} has tables but no d1_migrations, and its schema is not this version's baseline: ${refusal.detail}. Nothing was changed. Run the last release before the migrations were squashed on it first, then this one.`
  }
}
