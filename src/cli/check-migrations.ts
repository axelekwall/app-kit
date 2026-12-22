/**
 * `app-kit check-migrations`: the migration standard's check, run by an app's
 * `verify` and in CI. The rules are in `/sqlite` and `/sqlite/node`; this
 * reads the folder, the base branch and the supplied rows for them.
 */

import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"

import { readMigrations, type Migration } from "../sqlite/node/migrations.ts"
import { checkPrimaryKeys, replayMigrations, SuppliedRowsError } from "../sqlite/node/replay.ts"
import {
  checkHistory,
  checkLayout,
  checkStatements,
  type FolderEntry,
  type MigrationProblem,
} from "../sqlite/rules.ts"

export interface CheckMigrationsOptions {
  /** The migrations folder, relative to the app. */
  readonly dir: string
  /**
   * A git ref to hold the history against: the pull request's base branch.
   * Without one, the merge-base with `origin/main`, where there is one.
   */
  readonly base?: string
  /** Allow the squash: every migration on the base replaced by one baseline. */
  readonly squash: boolean
  /** A file of `INSERT`s for tables whose CHECKs refuse the generated row. */
  readonly rows?: string
}

export const CHECK_MIGRATIONS_USAGE =
  "app-kit check-migrations [--dir <folder>] [--base <ref>] [--squash] [--rows <file>]"

/**
 * The options, or a message naming what is wrong with the arguments. Without
 * `--base`, `APP_KIT_MIGRATIONS_BASE` gives it, and `APP_KIT_MIGRATIONS_SQUASH=1`
 * adds `--squash`: `worker.yml` sets them on a pull request, and a developer
 * sets the second to run the app's `verify` on a squash branch.
 */
export function parseCheckMigrations(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): CheckMigrationsOptions | string {
  let dir = "migrations"
  let base: string | undefined
  let squash = false
  let rows: string | undefined
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    const value = () => {
      const next = args[++index]
      if (next === undefined || next.startsWith("--")) throw new UsageError(`${arg} needs a value`)
      return next
    }
    try {
      if (arg === "--dir") dir = value()
      else if (arg === "--base") base = value()
      else if (arg === "--rows") rows = value()
      else if (arg === "--squash") squash = true
      else return `unknown argument ${String(arg)}`
    } catch (error) {
      if (error instanceof UsageError) return error.message
      throw error
    }
  }
  if (base === undefined) {
    base = env.APP_KIT_MIGRATIONS_BASE || undefined
    squash ||= env.APP_KIT_MIGRATIONS_SQUASH === "1"
  }
  return {
    dir,
    squash,
    ...(base === undefined ? {} : { base }),
    ...(rows === undefined ? {} : { rows }),
  }
}

class UsageError extends Error {}

/** A problem the check cannot get past: a missing folder, an unknown ref. */
export class CheckMigrationsRefusal extends Error {}

export interface CheckMigrationsResult {
  readonly migrations: number
  readonly problems: readonly MigrationProblem[]
  /** What the check found and does not fail on. */
  readonly warnings: readonly MigrationProblem[]
  /** What the history was held to, or why it was not, as a sentence. */
  readonly history: string
}

export function checkMigrations(
  app: string,
  options: CheckMigrationsOptions,
): CheckMigrationsResult {
  if (!existsSync(resolve(app, options.dir))) {
    throw new CheckMigrationsRefusal(`there is no folder ${options.dir}`)
  }
  // Real paths, so an absolute --dir through a symlink still lies inside the app for git.
  const folder = realpathSync(resolve(app, options.dir))
  const entries: FolderEntry[] = readdirSync(folder, { withFileTypes: true }).map((entry) => ({
    name: entry.name,
    // Only files: a directory named migration.sql is not a migration.
    files: entry.isDirectory()
      ? readdirSync(join(folder, entry.name), { withFileTypes: true })
          .filter((file) => !file.isDirectory())
          .map((file) => file.name)
      : null,
  }))
  const head = readMigrations(folder)
  const rows = options.rows === undefined ? undefined : readRows(resolve(app, options.rows))
  const base =
    options.base === undefined
      ? defaultBase(app, folder)
      : { ref: options.base, history: `History held to ${options.base}.` }
  if (options.squash && base.ref === null) {
    throw new CheckMigrationsRefusal(`--squash needs a base. ${base.history} Pass --base.`)
  }
  const problems = [
    ...checkLayout(entries),
    ...head.flatMap(checkStatements),
    ...(base.ref === null
      ? []
      : checkHistory(
          baseMigrations(app, base.ref, relative(realpathSync(app), folder)),
          // Flat files too, which the layout refuses, so an edited one reads as changed.
          [...head, ...flatMigrations(folder, entries)],
          { squash: options.squash },
        )),
    ...replay(head, rows),
  ]
  return {
    migrations: head.length,
    problems,
    warnings: checkPrimaryKeys(head),
    history: base.history,
  }
}

/**
 * The commit this branch left `origin/main` at. A `null` ref, with the reason,
 * where that cannot be told: the history rule is then skipped, as a check that
 * was not asked for a base must not fail for lack of one.
 */
function defaultBase(app: string, folder: string): { ref: string | null; history: string } {
  const git = (...args: string[]): string | null => {
    try {
      return execFileSync("git", args, {
        cwd: app,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim()
    } catch {
      return null
    }
  }
  const skipped = (reason: string) => ({ ref: null, history: `History not checked: ${reason}.` })
  const repository = git("rev-parse", "--show-toplevel")
  if (repository === null) return skipped("this is not a git repository")
  const inside = relative(realpathSync(repository), folder)
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    return skipped("the folder is outside this git repository")
  }
  // The full name, so a local branch or tag called origin/main is not taken for it.
  const main = "refs/remotes/origin/main"
  if (git("rev-parse", "--verify", "--quiet", `${main}^{commit}`) === null) {
    return skipped("there is no origin/main here")
  }
  const ref = git("merge-base", "HEAD", main)
  if (ref === null) return skipped("HEAD and origin/main share no commit here")
  return { ref, history: `History held to ${ref.slice(0, 12)}, the merge-base with origin/main.` }
}

/** Drizzle Kit 0.x's `<dir>/<name>.sql` files, as the history names them. */
function flatMigrations(folder: string, entries: readonly FolderEntry[]): Migration[] {
  return entries
    .filter(
      (entry) => entry.files === null && entry.name.endsWith(".sql") && !entry.name.startsWith("."),
    )
    .map((entry) => ({ name: entry.name, sql: readFileSync(join(folder, entry.name), "utf8") }))
}

function readRows(path: string): string {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    throw new CheckMigrationsRefusal(`cannot read --rows ${path}: ${(error as Error).message}`)
  }
}

function replay(head: readonly Migration[], rows: string | undefined): MigrationProblem[] {
  try {
    return replayMigrations(head, rows === undefined ? {} : { rows })
  } catch (error) {
    if (error instanceof SuppliedRowsError) throw new CheckMigrationsRefusal(error.message)
    throw error
  }
}

/**
 * The migrations at `ref`, read through git from the app's directory: each
 * `<dir>/<folder>/migration.sql`, and each flat `<dir>/<name>.sql` that
 * Drizzle Kit 0.x wrote, so squashing those away needs `--squash` too.
 *
 * When `dir` holds none at `ref`, the folder may have moved here in this
 * branch: then the migrations of every folder at `ref` that holds them
 * (`<folder>/*\/migration.sql`, or Kit 0.x's `<folder>/meta/_journal.json`)
 * and holds none in the app now count instead.
 */
function baseMigrations(app: string, ref: string, dir: string): Migration[] {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: app,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      // A squashed baseline with seed data can pass the default 1 MB.
      maxBuffer: 1024 * 1024 * 1024,
    })
  try {
    git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`)
  } catch {
    throw new CheckMigrationsRefusal(`${ref} is not a commit here; fetch it first`)
  }
  // git takes and prints paths relative to the app's directory.
  const folder = dir.replaceAll("\\", "/")
  const list = (path: string) => {
    try {
      return git("ls-tree", "-r", "--name-only", ref, "--", path).split("\n").filter(Boolean)
    } catch (error) {
      // A folder outside the repository, for one.
      throw new CheckMigrationsRefusal(`cannot read ${dir} at ${ref}: ${firstLine(error)}`)
    }
  }
  const read = (paths: readonly string[], prefix: string) =>
    paths.map((path) => ({ name: path.slice(prefix.length), sql: git("show", `${ref}:./${path}`) }))

  // An empty path is the app's directory itself, which git calls `.`.
  const own = migrationFiles(list(folder || "."), folder)
  if (own.length > 0) return read(own, prefixOf(folder))
  return movedFolders(list("."), folder)
    .filter((moved) => !holdsMigrations(join(app, moved)))
    .flatMap((moved) => read(migrationFiles(list(moved), moved), `${moved}/`))
}

/**
 * Whether `folder` holds a migration in the working tree, in either Drizzle
 * Kit layout. Hidden entries are not migrations, as `cf` skips them.
 */
function holdsMigrations(folder: string): boolean {
  if (!existsSync(folder)) return false
  return readdirSync(folder, { withFileTypes: true }).some((entry) =>
    entry.name.startsWith(".")
      ? false
      : entry.isDirectory()
        ? existsSync(join(folder, entry.name, "migration.sql"))
        : entry.name.endsWith(".sql"),
  )
}

/** The paths under `folder` that hold a migration, in either Drizzle Kit layout. */
function migrationFiles(paths: readonly string[], folder: string): string[] {
  const prefix = prefixOf(folder)
  return paths.filter(
    (path) =>
      path.startsWith(prefix) &&
      /^(?:[^/.][^/]*\/migration\.sql|[^/.][^/]*\.sql)$/.test(path.slice(prefix.length)),
  )
}

function prefixOf(folder: string): string {
  return folder === "" ? "" : `${folder}/`
}

/** The folders other than `folder` that hold migrations, among the app's paths. */
function movedFolders(paths: readonly string[], folder: string): string[] {
  const folders = new Set<string>()
  for (const path of paths) {
    const match = /^(.+)\/(?:[^/]+\/migration\.sql|meta\/_journal\.json)$/.exec(path)
    if (match?.[1] !== undefined && match[1] !== folder) folders.add(match[1])
  }
  return [...folders]
}

function firstLine(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr
  const text = typeof stderr === "string" && stderr !== "" ? stderr : String(error)
  return text.trim().split("\n")[0] ?? ""
}

/** The problems as the command prints them, one per line. */
export function describeProblems(problems: readonly MigrationProblem[]): string {
  return problems
    .map((problem) => `  ${problem.migration ?? "(folder)"}: ${problem.message} [${problem.rule}]`)
    .join("\n")
}
