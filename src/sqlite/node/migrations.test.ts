import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"

import { applyMigrations, readMigrations, type Migration } from "./migrations.ts"

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "app-kit-migrations-"))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function migration(dir: string, folder: string, sql: string) {
  await mkdir(join(dir, folder), { recursive: true })
  await writeFile(join(dir, folder, "migration.sql"), sql)
}

function names(file: DatabaseSync): string[] {
  const rows = file.prepare("SELECT name FROM d1_migrations ORDER BY id").all()
  return rows.map((row) => String(row.name))
}

function count(file: DatabaseSync, table: string): number {
  return Number(file.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n)
}

const PARENTS = "CREATE TABLE parent (id TEXT PRIMARY KEY, name TEXT NOT NULL);"
const CHILDREN =
  "CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent (id));"

describe("readMigrations", () => {
  test("reads each folder's migration.sql in cf's order", async () => {
    const dir = join(directory, "migrations")
    await migration(dir, "20261202090000_second", "SELECT 2;")
    await migration(dir, "20261201154432_init", "SELECT 1;")
    await mkdir(join(dir, "20261203000000_empty"))
    await writeFile(join(dir, "notes.sql"), "SELECT 0;")

    expect(readMigrations(dir)).toEqual([
      { name: "20261201154432_init/migration.sql", sql: "SELECT 1;" },
      { name: "20261202090000_second/migration.sql", sql: "SELECT 2;" },
    ])
  })

  test("fails on a missing folder", () => {
    expect(() => readMigrations(join(directory, "missing"))).toThrow(/ENOENT/)
  })
})

describe("applyMigrations", () => {
  const init: Migration = { name: "20261201154432_init/migration.sql", sql: PARENTS }
  const children: Migration = { name: "20261202090000_children/migration.sql", sql: CHILDREN }

  test("applies pending migrations in order and records them as cf does", () => {
    const file = new DatabaseSync(":memory:")
    expect(applyMigrations(file, [children, init])).toEqual([init.name, children.name])
    expect(names(file)).toEqual([init.name, children.name])
    expect(file.prepare("SELECT applied_at FROM d1_migrations").get()?.applied_at).toMatch(
      /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/,
    )
    expect(applyMigrations(file, [init, children])).toEqual([])
  })

  test("applies only what is new, including a name that sorts before an applied one", () => {
    const file = new DatabaseSync(":memory:")
    applyMigrations(file, [init])
    const early: Migration = { name: "20261101000000_early/migration.sql", sql: "SELECT 1;" }
    expect(applyMigrations(file, [init, early, children])).toEqual([early.name, children.name])
  })

  test("leaves neither the table nor the row of a failing migration", () => {
    const file = new DatabaseSync(":memory:")
    const broken: Migration = {
      name: "20261202090000_broken/migration.sql",
      sql: `${CHILDREN} INSERT INTO nowhere VALUES (1);`,
    }
    expect(() => applyMigrations(file, [init, broken])).toThrow(/no such table: nowhere/)
    expect(names(file)).toEqual([init.name])
    expect(file.prepare("SELECT 1 FROM sqlite_master WHERE name = 'child'").get()).toBeUndefined()
  })

  test("migrates with foreign keys on, so a cascading rebuild deletes as on D1", () => {
    const file = new DatabaseSync(":memory:")
    const cascading: Migration = {
      name: "20261202090000_children/migration.sql",
      sql: "CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent (id) ON DELETE CASCADE);",
    }
    applyMigrations(file, [init, cascading])
    file.exec("INSERT INTO parent VALUES ('p', 'P'); INSERT INTO child VALUES ('c', 'p');")
    // Kit's rebuild: the pragma does nothing inside the transaction, and the drop cascades.
    const rebuild: Migration = {
      name: "20261203000000_rebuild/migration.sql",
      sql: `PRAGMA foreign_keys=OFF;
        CREATE TABLE __new_parent (id TEXT PRIMARY KEY, name TEXT);
        INSERT INTO __new_parent SELECT id, name FROM parent;
        DROP TABLE parent;
        ALTER TABLE __new_parent RENAME TO parent;
        PRAGMA foreign_keys=ON;`,
    }
    applyMigrations(file, [init, cascading, rebuild])
    expect(count(file, "parent")).toBe(1)
    expect(count(file, "child")).toBe(0)
  })

  test("rolls back a migration that leaves broken references", () => {
    const file = new DatabaseSync(":memory:")
    applyMigrations(file, [init, children])
    file.exec("INSERT INTO parent VALUES ('p', 'P'); INSERT INTO child VALUES ('c', 'p');")
    const dropping: Migration = {
      name: "20261203000000_drop/migration.sql",
      sql: "PRAGMA defer_foreign_keys = on; DELETE FROM parent; PRAGMA defer_foreign_keys = off;",
    }
    expect(() => applyMigrations(file, [init, children, dropping])).toThrow(
      /20261203000000_drop.*broken foreign key references.*child → parent \(key 0\): 1 more/,
    )
    expect(count(file, "parent")).toBe(1)
    expect(names(file)).toEqual([init.name, children.name])
  })

  test("is not blocked by a broken reference already in the file", () => {
    const file = new DatabaseSync(":memory:")
    applyMigrations(file, [init, children])
    file.exec("PRAGMA foreign_keys = OFF; INSERT INTO child VALUES ('orphan', 'gone');")
    const later: Migration = { name: "20261203000000_later/migration.sql", sql: "SELECT 1;" }
    expect(applyMigrations(file, [init, children, later])).toEqual([later.name])
  })

  test("is not blocked by a broken reference a rebuild renumbers", () => {
    const file = new DatabaseSync(":memory:")
    applyMigrations(file, [init, children])
    file.exec(`INSERT INTO parent VALUES ('p', 'P');
      INSERT INTO child VALUES ('gap', 'p'), ('ok', 'p');
      PRAGMA foreign_keys = OFF; INSERT INTO child VALUES ('orphan', 'gone'); PRAGMA foreign_keys = ON;
      DELETE FROM child WHERE id = 'gap';`)
    const rebuild: Migration = {
      name: "20261203000000_rebuild/migration.sql",
      sql: `PRAGMA defer_foreign_keys = on;
        CREATE TABLE __new_child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent (id));
        INSERT INTO __new_child SELECT id, parent_id FROM child;
        DROP TABLE child;
        ALTER TABLE __new_child RENAME TO child;
        PRAGMA defer_foreign_keys = off;`,
    }
    expect(applyMigrations(file, [init, children, rebuild])).toEqual([rebuild.name])
    expect(count(file, "child")).toBe(2)
  })

  test("applies a trigger with statements in its body", () => {
    const file = new DatabaseSync(":memory:")
    const trigger: Migration = {
      name: "20261203000000_trigger/migration.sql",
      sql: `CREATE TABLE log (name TEXT);
        CREATE TRIGGER parent_log AFTER INSERT ON parent BEGIN
          INSERT INTO log VALUES (new.name);
          INSERT INTO log VALUES (new.name || '!');
        END;`,
    }
    applyMigrations(file, [init, trigger])
    file.exec("INSERT INTO parent VALUES ('p', 'P')")
    expect(count(file, "log")).toBe(2)
  })

  test("reads what another connection applied", () => {
    const path = join(directory, "app.sqlite")
    const first = new DatabaseSync(path)
    const second = new DatabaseSync(path)
    expect(applyMigrations(first, [init, children])).toEqual([init.name, children.name])
    expect(applyMigrations(second, [init, children])).toEqual([])
    first.close()
    second.close()
  })
})
