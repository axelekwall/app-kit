import { execFileSync, spawnSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"

import { parseCheckMigrations } from "./check-migrations.ts"

const MAIN = join(import.meta.dirname, "main.ts")

let repository: string
let app: string

/** The command as an app in a directory of a repository runs it. */
function checkMigrations(...args: string[]) {
  const child = spawnSync(process.execPath, [MAIN, "check-migrations", ...args], {
    cwd: app,
    encoding: "utf8",
    // worker.yml sets these on a pull request, for the app's own verify.
    env: withoutBase(process.env),
  })
  return { code: child.status, stdout: child.stdout, stderr: child.stderr }
}

function withoutBase(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { APP_KIT_MIGRATIONS_BASE: _, APP_KIT_MIGRATIONS_SQUASH: __, ...rest } = env
  return rest
}

function git(...args: string[]) {
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: repository, stdio: "ignore" })
}

async function addMigration(folder: string, sql: string) {
  await mkdir(join(app, "migrations", folder), { recursive: true })
  await writeFile(join(app, "migrations", folder, "migration.sql"), sql)
}

beforeEach(async () => {
  repository = await mkdtemp(join(tmpdir(), "app-kit-check-migrations-"))
  app = join(repository, "service")
  await mkdir(app)
  git("init", "-q", "-b", "main")
  git("config", "user.email", "test@example.com")
  git("config", "user.name", "Test")
  await addMigration("20261201000000_init", "CREATE TABLE note (id text PRIMARY KEY NOT NULL);")
  git("add", "-A")
  git("commit", "-q", "-m", "init")
})

afterEach(async () => {
  await rm(repository, { recursive: true, force: true })
})

describe("app-kit check-migrations", () => {
  test("passes a folder that follows the standard, against its base", async () => {
    await addMigration("20261202000000_more", "ALTER TABLE note ADD body text;")
    const result = checkMigrations("--base", "main")
    expect(result.stdout).toBe(
      "History held to main.\n2 migration(s) in migrations pass the check.\n",
    )
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
  })

  test("names every problem and exits 1", async () => {
    await writeFile(
      join(app, "migrations/20261201000000_init/migration.sql"),
      "CREATE TABLE note (id text);",
    )
    await addMigration("20261202000000_off", "PRAGMA foreign_keys=OFF;")
    const result = checkMigrations("--base", "main")
    expect(result.code).toBe(1)
    expect(result.stderr).toContain("2 problem(s) in migrations:")
    expect(result.stderr).toContain(
      "20261202000000_off/migration.sql: statement 1 sets PRAGMA foreign_keys",
    )
    expect(result.stderr).toContain(
      "20261201000000_init/migration.sql: 20261201000000_init/migration.sql is on the base and changed here",
    )
  })

  test("allows the squash only with --squash", async () => {
    await rm(join(app, "migrations/20261201000000_init"), { recursive: true })
    await addMigration("20261203000000_baseline", "CREATE TABLE note (id text PRIMARY KEY);")
    expect(checkMigrations("--base", "main").code).toBe(1)
    expect(checkMigrations("--base", "main", "--squash").code).toBe(0)
  })

  test("holds Drizzle Kit 0.x's flat files on the base as history", async () => {
    await rm(join(app, "migrations"), { recursive: true })
    await mkdir(join(app, "migrations/meta"), { recursive: true })
    await writeFile(
      join(app, "migrations/0000_init.sql"),
      "CREATE TABLE note (id text PRIMARY KEY);",
    )
    await writeFile(join(app, "migrations/0001_body.sql"), "ALTER TABLE note ADD body text;")
    await writeFile(join(app, "migrations/meta/_journal.json"), "{}")
    // Hidden files are not migrations, on the base or on the branch.
    await writeFile(join(app, "migrations/.seed.sql"), "SELECT 1;")
    git("add", "-A")
    git("commit", "-q", "-m", "flat")

    // Editing one: the layout refuses the flat files, and the history the change.
    await writeFile(join(app, "migrations/0001_body.sql"), "ALTER TABLE note ADD text text;")
    const edited = checkMigrations("--base", "main")
    expect(edited.stderr).toContain("0001_body.sql: 0001_body.sql is on the base and changed here")
    expect(edited.code).toBe(1)

    // Squashing them into the 1.0 layout.
    await rm(join(app, "migrations"), { recursive: true })
    await mkdir(join(app, "migrations"))
    await writeFile(join(app, "migrations/.seed.sql"), "SELECT 2;")
    await addMigration(
      "20261203000000_baseline",
      "CREATE TABLE note (id text PRIMARY KEY, body text);",
    )
    const squashed = checkMigrations("--base", "main")
    expect(squashed.stderr).toContain("0000_init.sql is on the base and removed here")
    expect(squashed.stderr).toContain("0001_body.sql is on the base and removed here")
    expect(squashed.stderr).not.toContain(".seed.sql")
    expect(squashed.code).toBe(1)
    expect(checkMigrations("--base", "main", "--squash").code).toBe(0)
  })

  test("holds a folder that moved since the base as history", async () => {
    // Another folder of migrations that stays, such as a fixture, is not the moved one.
    await mkdir(join(app, "tests/fixtures/migrations/1_fixture"), { recursive: true })
    await writeFile(join(app, "tests/fixtures/migrations/1_fixture/migration.sql"), "SELECT 1;")
    git("mv", "service/migrations", "service/db")
    git("add", "-A")
    git("commit", "-q", "-m", "migrations in db/")

    // A move alone keeps every name and its SQL.
    git("mv", "service/db", "service/migrations")
    expect(checkMigrations("--base", "main").code).toBe(0)

    // A move that squashes is a squash, even when the old folder is left with other files.
    await rm(join(app, "migrations"), { recursive: true })
    await mkdir(join(app, "db/meta"), { recursive: true })
    await writeFile(join(app, "db/meta/_journal.json"), "{}")
    await writeFile(join(app, "db/.seed.sql"), "SELECT 1;")
    await addMigration("20261203000000_baseline", "CREATE TABLE note (id text PRIMARY KEY);")
    const squashed = checkMigrations("--base", "main")
    expect(squashed.stderr).toContain(
      "20261201000000_init/migration.sql is on the base and removed here",
    )
    expect(squashed.stderr).not.toContain("1_fixture")
    expect(squashed.code).toBe(1)
    expect(checkMigrations("--base", "main", "--squash").code).toBe(0)
  })

  test("refuses an unknown base, and a missing folder, with a message", async () => {
    const unknown = checkMigrations("--base", "origin/nowhere")
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain("origin/nowhere is not a commit here")
    const missing = checkMigrations("--dir", "db")
    expect(missing.stderr).toBe("app-kit check-migrations: there is no folder db\n")
    expect(missing.code).toBe(1)
  })

  test("reads the supplied rows from the app's directory", async () => {
    await writeFile(join(app, "rows.sql"), "DELETE FROM note;")
    const result = checkMigrations("--rows", "rows.sql")
    expect(result.stderr).toBe("app-kit check-migrations: --rows: statement 1 is not an INSERT\n")
    expect(result.code).toBe(1)
    const missing = checkMigrations("--rows", "none.sql")
    expect(missing.stderr).toMatch(/^app-kit check-migrations: cannot read --rows .*none\.sql: /)
    expect(missing.code).toBe(1)
  })

  test("refuses a folder outside the repository with --base", async () => {
    const outside = await mkdtemp(join(tmpdir(), "app-kit-outside-"))
    try {
      await mkdir(join(outside, "20261201000000_init"))
      await writeFile(join(outside, "20261201000000_init/migration.sql"), "CREATE TABLE x (id);")
      const result = checkMigrations("--dir", outside, "--base", "main")
      expect(result.stderr).toMatch(/^app-kit check-migrations: cannot read .* at main: /)
      expect(result.code).toBe(1)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  test("refuses a folder whose migration.sql is a directory", async () => {
    await mkdir(join(app, "migrations/20261202000000_odd/migration.sql"), { recursive: true })
    const result = checkMigrations()
    expect(result.stderr).toContain("20261202000000_odd")
    expect(result.code).toBe(1)
  })

  test("takes the app's own directory as the folder", async () => {
    app = join(app, "migrations")
    expect(checkMigrations("--dir", ".", "--base", "main").code).toBe(0)
    await writeFile(join(app, "20261201000000_init/migration.sql"), "SELECT 1;")
    const edited = checkMigrations("--dir", ".", "--base", "main")
    expect(edited.stderr).toContain("is on the base and changed here")
    expect(edited.code).toBe(1)
  })

  test("takes an absolute folder", async () => {
    const result = checkMigrations("--dir", join(app, "migrations"), "--base", "main")
    expect(result.code).toBe(0)
  })
})

describe("app-kit check-migrations without --base", () => {
  /** What a fetch leaves: origin/main at this commit. */
  const fetched = () => git("update-ref", "refs/remotes/origin/main", "HEAD")
  const head = () =>
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: repository, encoding: "utf8" }).slice(0, 12)

  test("holds the history to the merge-base with origin/main", async () => {
    fetched()
    const base = head()
    // origin/main moves on with a migration this branch does not have.
    await addMigration("20261205000000_theirs", "CREATE TABLE theirs (id integer PRIMARY KEY);")
    git("add", "-A")
    git("commit", "-q", "-m", "theirs")
    fetched()
    git("switch", "-q", "-c", "branch", base)
    // A tag of the same name is not the remote's branch.
    git("tag", "origin/main", "HEAD")

    await addMigration("20261202000000_mine", "ALTER TABLE note ADD body text;")
    const passed = checkMigrations()
    expect(passed.stdout).toBe(
      `History held to ${base}, the merge-base with origin/main.\n2 migration(s) in migrations pass the check.\n`,
    )
    expect(passed.code).toBe(0)

    await addMigration("20261201000000_init", "CREATE TABLE note (id integer PRIMARY KEY);")
    const edited = checkMigrations()
    expect(edited.stderr).toContain(
      "20261201000000_init/migration.sql is on the base and changed here",
    )
    expect(edited.stdout).toBe(`History held to ${base}, the merge-base with origin/main.\n`)
    expect(edited.code).toBe(1)
  })

  test("allows the squash with --squash, or with worker.yml's variable", async () => {
    fetched()
    await rm(join(app, "migrations/20261201000000_init"), { recursive: true })
    await addMigration("20261203000000_baseline", "CREATE TABLE note (id integer PRIMARY KEY);")
    expect(checkMigrations().code).toBe(1)
    expect(checkMigrations("--squash").code).toBe(0)
    const child = spawnSync(process.execPath, [MAIN, "check-migrations"], {
      cwd: app,
      encoding: "utf8",
      env: { ...withoutBase(process.env), APP_KIT_MIGRATIONS_SQUASH: "1" },
    })
    expect(child.status).toBe(0)
  })

  test("says why the history is not checked, and checks the rest", async () => {
    const none = checkMigrations()
    expect(none.stdout).toContain("History not checked: there is no origin/main here.\n")
    expect(none.code).toBe(0)
    const squash = checkMigrations("--squash")
    expect(squash.stderr).toContain("--squash needs a base")
    expect(squash.code).toBe(1)

    fetched()
    git("switch", "-q", "--orphan", "unrelated")
    git("commit", "-q", "--allow-empty", "-m", "unrelated")
    await addMigration("20261201000000_init", "CREATE TABLE note (id integer PRIMARY KEY);")
    const unrelated = checkMigrations()
    expect(unrelated.stdout).toContain("HEAD and origin/main share no commit here")
    expect(unrelated.code).toBe(0)

    const outside = await mkdtemp(join(tmpdir(), "app-kit-outside-"))
    try {
      await mkdir(join(outside, "20261201000000_init"))
      await writeFile(
        join(outside, "20261201000000_init/migration.sql"),
        "CREATE TABLE x (id integer PRIMARY KEY);",
      )
      const elsewhere = checkMigrations("--dir", outside)
      expect(elsewhere.stdout).toContain("the folder is outside this git repository")
      expect(elsewhere.code).toBe(0)
      app = outside
      const plain = checkMigrations("--dir", ".")
      expect(plain.stdout).toContain("this is not a git repository")
      expect(plain.code).toBe(0)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  test("warns about a key that can hold NULL, and passes", async () => {
    await addMigration("20261202000000_tag", "CREATE TABLE tag (id text PRIMARY KEY);")
    const result = checkMigrations()
    expect(result.stderr).toContain("1 warning(s) in migrations:")
    expect(result.stderr).toMatch(
      /20261202000000_tag\/migration\.sql: tag\.id .*can hold NULL.*\[nullable-primary-key\]/,
    )
    expect(result.code).toBe(0)
  })
})

describe("parseCheckMigrations", () => {
  test("reads the options, with the folder defaulting to migrations", () => {
    expect(parseCheckMigrations([])).toEqual({ dir: "migrations", squash: false })
    expect(
      parseCheckMigrations(["--dir", "db", "--base", "origin/main", "--squash", "--rows", "r.sql"]),
    ).toEqual({
      dir: "db",
      base: "origin/main",
      squash: true,
      rows: "r.sql",
    })
  })

  test("takes the base from worker.yml's environment when --base is absent", () => {
    const env = { APP_KIT_MIGRATIONS_BASE: "HEAD^1", APP_KIT_MIGRATIONS_SQUASH: "1" }
    expect(parseCheckMigrations([], env)).toEqual({
      dir: "migrations",
      base: "HEAD^1",
      squash: true,
    })
    expect(parseCheckMigrations(["--base", "main"], env)).toMatchObject({
      base: "main",
      squash: false,
    })
    // The variable alone allows the squash against the default base.
    expect(
      parseCheckMigrations([], { APP_KIT_MIGRATIONS_BASE: "", APP_KIT_MIGRATIONS_SQUASH: "1" }),
    ).toEqual({ dir: "migrations", squash: true })
  })

  test("names what is wrong", () => {
    expect(parseCheckMigrations(["--base"])).toBe("--base needs a value")
    expect(parseCheckMigrations(["--force"])).toBe("unknown argument --force")
  })
})
