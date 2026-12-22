import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"

import type { Migration } from "./migrations.ts"
import { describeRefusal, openDatabase, preMigrationCopies, type OpenOptions } from "./open.ts"

const NOTE: Migration = {
  name: "20260101000001_note/migration.sql",
  sql: "CREATE TABLE note (id text PRIMARY KEY NOT NULL, body text NOT NULL);",
}
const NOTE_INDEX: Migration = {
  name: "20260101000002_note_index/migration.sql",
  sql: "CREATE INDEX note_body ON note (body);",
}

let directory: string
let path: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "app-kit-open-"))
  path = join(directory, "app.sqlite")
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function openAndClose(migrations: readonly Migration[], options: Partial<OpenOptions> = {}) {
  const opened = openDatabase(path, { create: true, migrations, ...options })
  if (!opened.ok) throw new Error(describeRefusal(opened.refusal))
  opened.value.db.close()
  return opened.value
}

function run(statements: string) {
  const file = new DatabaseSync(path)
  file.exec(statements)
  file.close()
}

function query(statement: string) {
  const file = new DatabaseSync(path, { readOnly: true })
  try {
    return file.prepare(statement).all()
  } finally {
    file.close()
  }
}

const bytes = () => readFileSync(path)

/** A millisecond timestamp, as `Date.now` gives one. */
const at = (offset: number) => 1_765_000_000_000 + offset

describe("a fresh file", () => {
  test("is created and brought up to the migrations, with no copy", () => {
    const opened = openAndClose([NOTE_INDEX, NOTE])
    expect(opened.applied).toEqual([NOTE.name, NOTE_INDEX.name])
    expect(opened.backup).toBeNull()
    expect(opened.adopted).toBeNull()
    expect(opened.warnings).toEqual([])
    expect(query("SELECT name FROM d1_migrations ORDER BY id").map((row) => row.name)).toEqual([
      NOTE.name,
      NOTE_INDEX.name,
    ])
  })

  test("is refused, not created, when the caller only reads", () => {
    const opened = openDatabase(path, { create: false, migrations: [NOTE] })
    expect(opened.ok ? null : opened.refusal.kind).toBe("absent")
    expect(existsSync(path)).toBe(false)
  })

  test("gets the pragmas", async () => {
    const opened = openDatabase(path, { create: true, migrations: [] })
    if (!opened.ok) throw new Error("refused")
    const { db } = opened.value
    const pragma = async (name: string) =>
      Object.values((await db.get<Record<string, unknown>>(sql.raw(`PRAGMA ${name}`))) ?? {})[0]
    expect(await pragma("journal_mode")).toBe("wal")
    expect(await pragma("busy_timeout")).toBe(5000)
    expect(await pragma("synchronous")).toBe(1)
    expect(await pragma("foreign_keys")).toBe(1)
    expect(await pragma("legacy_alter_table")).toBe(0)
    db.close()
  })

  test("syncs every commit in rollback-journal mode, and as asked in either", async () => {
    const synchronous = async (options: Partial<OpenOptions>) => {
      const opened = openDatabase(path, { create: true, migrations: [], ...options })
      if (!opened.ok) throw new Error(describeRefusal(opened.refusal))
      const row = await opened.value.db.get<{ synchronous: number }>(sql`PRAGMA synchronous`)
      opened.value.db.close()
      return row?.synchronous
    }
    expect(await synchronous({ journalMode: "delete" })).toBe(2)
    expect(await synchronous({ journalMode: "delete", synchronous: "normal" })).toBe(1)
    expect(await synchronous({ synchronous: "full" })).toBe(2)
    expect(await synchronous({ synchronous: "extra" })).toBe(3)
  })

  test("sets the limits on the connection, after the migrations", async () => {
    const wide: Migration = {
      name: "20260101000009_wide/migration.sql",
      sql: `CREATE TABLE wide (body text); INSERT INTO wide VALUES ('${"x".repeat(200)}');`,
    }
    const opened = openDatabase(path, {
      create: true,
      migrations: [wide],
      limits: { sqlLength: 100 },
    })
    if (!opened.ok) throw new Error("refused")
    const { db } = opened.value
    expect(await db.all(sql`SELECT 1 AS one`)).toEqual([{ one: 1 }])
    await expect(async () => db.all(sql.raw(`SELECT '${"x".repeat(100)}'`))).rejects.toThrow()
    db.close()
  })

  test("takes the rollback journal when asked", () => {
    openAndClose([NOTE], { journalMode: "delete" })
    expect(query("PRAGMA journal_mode")).toEqual([{ journal_mode: "delete" }])
  })
})

describe("pending migrations", () => {
  test("are applied without a copy when the file holds no data", () => {
    openAndClose([NOTE])
    const opened = openAndClose([NOTE, NOTE_INDEX])
    expect(opened.applied).toEqual([NOTE_INDEX.name])
    expect(opened.backup).toBeNull()
  })

  test("are applied after a VACUUM INTO copy when the file holds data", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'kept')")
    const opened = openAndClose([NOTE, NOTE_INDEX], { now: () => at(1000) })

    expect(opened.backup).toBe(
      join(directory, `app.before-20260101000002_note_index-${at(1000)}.sqlite`),
    )
    const copy = new DatabaseSync(opened.backup ?? "", { readOnly: true })
    expect(copy.prepare("SELECT body FROM note").all()).toEqual([{ body: "kept" }])
    expect(copy.prepare("SELECT 1 FROM sqlite_master WHERE name = 'note_body'").get()).toBe(
      undefined,
    )
    copy.close()
  })

  test("are not applied when the copy fails part-way, and no partial copy is left", () => {
    openAndClose([NOTE])
    run(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50) INSERT INTO note SELECT hex(randomblob(8)), hex(randomblob(2000)) FROM n",
    )
    const before = bytes()
    // A file-size limit lets VACUUM INTO create its target and then fail writing it.
    const script = join(directory, "open.ts")
    writeFileSync(
      script,
      `import { openDatabase } from ${JSON.stringify(join(import.meta.dirname, "open.ts"))}
openDatabase(${JSON.stringify(path)}, { migrations: ${JSON.stringify([NOTE, NOTE_INDEX])} })`,
    )
    const child = spawnSync(
      "sh",
      ["-c", 'ulimit -f 64; exec "$0" "$1"', process.execPath, script],
      {
        encoding: "utf8",
      },
    )

    expect(child.stderr).toContain("disk I/O error")
    expect(child.status).not.toBe(0)
    expect(
      readdirSync(directory).filter((name) => name !== "open.ts" && !name.startsWith("app.sqlite")),
    ).toEqual([])
    expect(bytes()).toEqual(before)
  })

  test("keep only the newest copies", () => {
    const steps = Array.from({ length: 5 }, (_, index): Migration => ({
      name: `2026010100010${index}_step/migration.sql`,
      sql: `CREATE TABLE step_${index} (id text PRIMARY KEY NOT NULL);`,
    }))
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'kept')")
    // The app's own files with similar names are not copies, and are never pruned: a reset
    // command's backup, a copy named before 13-digit stamps, and one before an unknown folder.
    const own = [
      "app.before-upgrade.sqlite",
      "app.before-reset-2.sqlite",
      "app.before-0005_x-2.sqlite",
      `app.before-20250101000000_gone-${at(-1)}.sqlite`,
    ]
    for (const name of own) writeFileSync(join(directory, name), "mine")
    for (let count = 1; count <= steps.length; count++) {
      openAndClose([NOTE, ...steps.slice(0, count)], { now: () => at(count), copiesKept: 2 })
    }
    const names = (copies: string[]) => copies.map((copy) => copy.replace(`${directory}/`, ""))
    expect(names(preMigrationCopies(path, [NOTE, ...steps]))).toEqual([
      `app.before-20260101000104_step-${at(5)}.sqlite`,
      `app.before-20260101000103_step-${at(4)}.sqlite`,
    ])
    for (const name of own) expect(readFileSync(join(directory, name), "utf8")).toBe("mine")
    // Without the migrations, any folder with a 13-digit stamp counts.
    expect(names(preMigrationCopies(path))).toContain(own[3])
  })

  test("are named with a 13-digit stamp, so a short clock still names a copy", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'kept')")
    expect(openAndClose([NOTE, NOTE_INDEX], { now: () => 5 }).backup).toBe(
      join(directory, "app.before-20260101000002_note_index-0000000000005.sqlite"),
    )
    expect(preMigrationCopies(path, [NOTE_INDEX])).toHaveLength(1)
  })

  test("are named with a 13-digit stamp from a clock below zero", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'kept')")
    expect(openAndClose([NOTE, NOTE_INDEX], { now: () => -5 }).backup).toBe(
      join(directory, "app.before-20260101000002_note_index-0000000000000.sqlite"),
    )
  })
})

describe("a migration that keeps failing", () => {
  test("keeps the copy from before it, however often it is retried", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'kept')")
    const failing: Migration = {
      name: "20260101000005_failing/migration.sql",
      sql: "CREATE TABLE extra (id text); INSERT INTO missing VALUES (1);",
    }
    for (let attempt = 1; attempt <= 5; attempt++) {
      expect(() =>
        openDatabase(path, {
          create: true,
          migrations: [NOTE, failing],
          copiesKept: 1,
          now: () => at(attempt),
        }),
      ).toThrow("no such table: missing")
    }
    expect(preMigrationCopies(path).map((copy) => copy.replace(`${directory}/`, ""))).toEqual([
      `app.before-20260101000005_failing-${at(1)}.sqlite`,
    ])
  })

  test("with no copies kept, reports none", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'kept')")
    expect(openAndClose([NOTE, NOTE_INDEX], { copiesKept: 0 }).backup).toBeNull()
    expect(preMigrationCopies(path)).toEqual([])
  })
})

describe("refusals leave the file unchanged", () => {
  test("a file written by a newer version", () => {
    openAndClose([NOTE, NOTE_INDEX])
    const before = bytes()
    const opened = openDatabase(path, { create: true, migrations: [NOTE] })
    expect(opened.ok ? null : opened.refusal).toEqual({
      kind: "newer-schema",
      path,
      unknown: NOTE_INDEX.name,
      newestKnown: NOTE.name,
    })
    expect(bytes().equals(before)).toBe(true)
    if (!opened.ok) expect(describeRefusal(opened.refusal)).toContain("Nothing was changed")
  })

  test("a file that is not a database", () => {
    writeFileSync(path, "not a database at all, just text that is long enough to be a header")
    const before = bytes()
    const opened = openDatabase(path, { create: true, migrations: [NOTE] })
    expect(opened.ok ? null : opened.refusal.kind).toBe("unreadable")
    expect(bytes().equals(before)).toBe(true)
  })

  test("a file with tables whose schema is not the baseline's", () => {
    run("CREATE TABLE note (id text PRIMARY KEY NOT NULL, body text)")
    const before = bytes()
    const opened = openDatabase(path, { create: true, migrations: [NOTE] })
    expect(opened.ok ? null : opened.refusal.kind).toBe("not-adoptable")
    if (!opened.ok) expect(describeRefusal(opened.refusal)).toContain("table note differs")
    expect(bytes().equals(before)).toBe(true)
  })

  test("a file with tables when no migrations ship", () => {
    run("CREATE TABLE note (id text PRIMARY KEY NOT NULL)")
    const before = bytes()
    const opened = openDatabase(path, { create: true, migrations: [] })
    expect(opened.ok ? null : opened.refusal).toMatchObject({
      kind: "not-adoptable",
      reason: "no-baseline",
    })
    expect(bytes().equals(before)).toBe(true)
  })
})

describe("a file that goes away while it is being opened", () => {
  const remove = () => {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true })
  }

  test.each([true, false])("before the inspection, is not created again (create: %s)", (create) => {
    openAndClose([NOTE])
    const opened = openDatabase(path, { create, migrations: [NOTE], beforeInspecting: remove })
    expect(opened.ok ? null : opened.refusal).toEqual({ kind: "absent", path })
    expect(existsSync(path)).toBe(false)
  })

  test("after the inspection, is not created by a caller that only reads", () => {
    openAndClose([NOTE])
    const opened = openDatabase(path, {
      create: false,
      migrations: [NOTE],
      beforeMigrating: remove,
    })
    expect(opened.ok ? null : opened.refusal).toEqual({ kind: "absent", path })
    expect(existsSync(path)).toBe(false)
  })

  test("a path through a symlink and .. still opens the file it names", () => {
    const named = join(directory, "far", "app.sqlite")
    mkdirSync(join(directory, "far", "data"), { recursive: true })
    symlinkSync(join(directory, "far", "data"), join(directory, "link"))
    // Both exist: the file beside the link, and the one the path names.
    openAndClose([NOTE])
    const beside = path
    path = named
    openAndClose([NOTE])

    path = `${directory}/link/../app.sqlite`
    const opened = openDatabase(path, { create: false, migrations: [NOTE, NOTE_INDEX] })
    if (!opened.ok) throw new Error(describeRefusal(opened.refusal))
    opened.value.db.close()
    const count = "SELECT count(*) AS n FROM d1_migrations"
    path = named
    expect(query(count)).toEqual([{ n: 2 }])
    path = beside
    expect(query(count)).toEqual([{ n: 1 }])
  })

  test("a path with characters a URI reserves still opens the file it names", () => {
    path = join(directory, "a b?mode=ro#100%.sqlite")
    openAndClose([NOTE])
    const opened = openDatabase(path, { create: false, migrations: [NOTE, NOTE_INDEX] })
    if (!opened.ok) throw new Error(describeRefusal(opened.refusal))
    expect(opened.value.applied).toEqual([NOTE_INDEX.name])
    opened.value.db.close()
    expect(readdirSync(directory)).toEqual(["a b?mode=ro#100%.sqlite"])
  })
})

describe("a file another connection has open", () => {
  test("is refused as locked when the journal mode cannot be switched", () => {
    openAndClose([NOTE])
    const other = new DatabaseSync(path)
    other.prepare("SELECT * FROM note").all()
    const opened = openDatabase(path, {
      create: true,
      migrations: [NOTE, NOTE_INDEX],
      journalMode: "delete",
    })
    expect(opened.ok ? null : opened.refusal).toMatchObject({ kind: "locked", path })
    if (!opened.ok) {
      expect(describeRefusal(opened.refusal)).toMatch(
        /could not be switched to delete mode.*No migration was applied\. Close whatever else has the file open/,
      )
    }
    other.close()
    expect(query("SELECT name FROM d1_migrations").map((row) => row.name)).toEqual([NOTE.name])
    expect(openAndClose([NOTE, NOTE_INDEX], { journalMode: "delete" }).applied).toEqual([
      NOTE_INDEX.name,
    ])
  })

  test("copies the file again after a refusal when something was written in between", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'before')")
    const other = new DatabaseSync(path)
    other.prepare("SELECT * FROM note").all()
    // A clock that stands still, so the second copy cannot take the first one's name.
    const options = {
      create: true,
      migrations: [NOTE, NOTE_INDEX],
      journalMode: "delete",
      now: () => 1_700_000_000_000,
    } as const
    const refused = openDatabase(path, options)
    expect(refused.ok ? null : refused.refusal.kind).toBe("locked")
    expect(preMigrationCopies(path)).toHaveLength(1)

    // Nothing written since: the same copy serves.
    openDatabase(path, options)
    expect(preMigrationCopies(path)).toHaveLength(1)

    other.exec("INSERT INTO note VALUES ('n2', 'after the refusal')")
    other.close()
    const { backup } = openAndClose(options.migrations, options)
    const copy = new DatabaseSync(backup ?? "", { readOnly: true })
    expect(copy.prepare("SELECT id FROM note ORDER BY id").all()).toEqual([
      { id: "n1" },
      { id: "n2" },
    ])
    copy.close()
  })

  test("keeps the copy of what was migrated when pruning, on a clock that stands still", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'before')")
    const options = {
      create: true,
      migrations: [NOTE, NOTE_INDEX],
      journalMode: "delete",
      copiesKept: 1,
      now: () => 1_700_000_000_000,
    } as const
    const other = new DatabaseSync(path)
    other.prepare("SELECT * FROM note").all()
    expect(openDatabase(path, options).ok).toBe(false)
    other.exec("UPDATE note SET body = 'between'")
    expect(openDatabase(path, options).ok).toBe(false)
    // Back to what the first copy holds.
    other.exec("UPDATE note SET body = 'before'")
    other.close()

    const { backup } = openAndClose(options.migrations, options)
    expect(preMigrationCopies(path)).toEqual([backup])
    const copy = new DatabaseSync(backup ?? "", { readOnly: true })
    expect(copy.prepare("SELECT body FROM note").all()).toEqual([{ body: "before" }])
    copy.close()
  })

  test("keeps the copy from before an adoption when the switch after it is refused", () => {
    run("CREATE TABLE note (id text PRIMARY KEY NOT NULL, body text NOT NULL)")
    run("INSERT INTO note VALUES ('n1', 'kept'); PRAGMA journal_mode = WAL")
    const other = new DatabaseSync(path)
    other.prepare("SELECT * FROM note").all()
    const opened = openDatabase(path, { create: true, migrations: [NOTE], journalMode: "delete" })
    other.close()
    expect(opened.ok ? null : opened.refusal.kind).toBe("locked")
    expect(preMigrationCopies(path)).toHaveLength(1)
  })

  test("is refused as locked, not unreadable, when it cannot be read", { timeout: 30_000 }, () => {
    openAndClose([NOTE], { journalMode: "delete" })
    const other = new DatabaseSync(path)
    other.exec("BEGIN EXCLUSIVE")
    const opened = openDatabase(path, { create: false, migrations: [NOTE] })
    other.close()
    expect(opened.ok ? null : opened.refusal.kind).toBe("locked")
  })
})

describe("a file another process migrates after it was inspected", () => {
  test("is refused when that process was a newer version", () => {
    openAndClose([NOTE])
    const opened = openDatabase(path, {
      create: true,
      migrations: [NOTE],
      beforeMigrating: () => openAndClose([NOTE, NOTE_INDEX]),
    })
    expect(opened.ok ? null : opened.refusal.kind).toBe("newer-schema")
  })

  test("is not adopted again when another open adopted it after the inspection", () => {
    run(`${NOTE.sql} INSERT INTO note VALUES ('n1', 'kept');`)
    const opened = openDatabase(path, {
      create: true,
      migrations: [NOTE, NOTE_INDEX],
      beforeMigrating: () => openAndClose([NOTE]),
    })
    if (!opened.ok) throw new Error(describeRefusal(opened.refusal))
    opened.value.db.close()
    expect(opened.value.adopted).toBeNull()
    expect(opened.value.applied).toEqual([NOTE_INDEX.name])
    expect(query("SELECT name FROM d1_migrations ORDER BY id").map((row) => row.name)).toEqual([
      NOTE.name,
      NOTE_INDEX.name,
    ])
  })
})

describe("a file built by the migrations before a squash", () => {
  const OLD_HISTORY = `
    CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);
    INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('h1', 1), ('h2', 2);
    CREATE TABLE note (id text PRIMARY KEY NOT NULL);
    ALTER TABLE note ADD body text NOT NULL DEFAULT '';
    INSERT INTO note VALUES ('n1', 'kept');
  `

  test("is adopted onto the baseline, copied first, and then migrated", () => {
    run(OLD_HISTORY)
    const opened = openAndClose([NOTE_INDEX, NOTE_BASELINE], { now: () => at(7) })
    expect(opened.adopted).toBe(NOTE_BASELINE.name)
    expect(opened.warnings).toEqual([
      "note.id is NOT NULL in the file and can hold NULL in the baseline",
    ])
    expect(opened.applied).toEqual([NOTE_INDEX.name])
    expect(opened.backup).toBe(join(directory, `app.before-20260101000001_note-${at(7)}.sqlite`))
    expect(query("SELECT name FROM d1_migrations ORDER BY id").map((row) => row.name)).toEqual([
      NOTE_BASELINE.name,
      NOTE_INDEX.name,
    ])
    expect(query("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'")).toEqual([])
    expect(query("SELECT id, body FROM note")).toEqual([{ id: "n1", body: "kept" }])
  })

  test("is copied before adoption even when nothing else is pending", () => {
    run(OLD_HISTORY)
    const opened = openAndClose([NOTE_BASELINE], { now: () => at(8) })
    expect(opened.adopted).toBe(NOTE_BASELINE.name)
    expect(opened.applied).toEqual([])
    expect(opened.backup).not.toBeNull()
  })
})

const NOTE_BASELINE: Migration = {
  name: NOTE.name,
  sql: "CREATE TABLE `note` (\n\t`id` text PRIMARY KEY,\n\t`body` text DEFAULT '' NOT NULL\n);",
}

describe("a migration that breaks a foreign key", () => {
  // Foreign keys are on while migrating, as on D1, so the insert itself fails.
  test("is rolled back with its row", () => {
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'x')")
    const broken: Migration = {
      name: "20260101000003_broken/migration.sql",
      sql: "CREATE TABLE tag (id text PRIMARY KEY, note_id text REFERENCES note(id));\n--> statement-breakpoint\nINSERT INTO tag VALUES ('t', 'missing');",
    }
    expect(() => openDatabase(path, { create: true, migrations: [NOTE, broken] })).toThrow(
      "FOREIGN KEY constraint failed",
    )
    expect(query("SELECT 1 FROM sqlite_master WHERE name = 'tag'")).toEqual([])
  })
})

describe("a migration that rebuilds a table the way Drizzle Kit does", () => {
  test("renames it with its table-qualified CHECK constraints rewritten", () => {
    const rebuild: Migration = {
      name: "20260101000004_note_rebuild/migration.sql",
      sql: [
        'CREATE TABLE `__new_note` (`id` text PRIMARY KEY NOT NULL, `body` text NOT NULL, CONSTRAINT "note_body_short" CHECK(length("__new_note"."body") < 10));',
        "INSERT INTO `__new_note`(`id`, `body`) SELECT `id`, `body` FROM `note`;",
        "DROP TABLE `note`;",
        "ALTER TABLE `__new_note` RENAME TO `note`;",
      ].join("\n--> statement-breakpoint\n"),
    }
    openAndClose([NOTE])
    run("INSERT INTO note VALUES ('n1', 'x')")
    openAndClose([NOTE, rebuild])
    expect(String(query("SELECT sql FROM sqlite_master WHERE name = 'note'")[0]?.sql)).toContain(
      'CHECK(length("note"."body") < 10)',
    )
    expect(query("SELECT id FROM note")).toEqual([{ id: "n1" }])
  })
})

describe("two connections to one file", () => {
  test("see each other's committed writes", async () => {
    const first = openDatabase(path, { create: true, migrations: [NOTE] })
    const second = openDatabase(path, { create: true, migrations: [NOTE] })
    if (!first.ok || !second.ok) throw new Error("refused")
    await first.value.db.run(sql`INSERT INTO note VALUES ('n1', 'from the first')`)
    expect(await second.value.db.all(sql`SELECT body FROM note`)).toEqual([
      { body: "from the first" },
    ])
    first.value.db.close()
    second.value.db.close()
  })
})
