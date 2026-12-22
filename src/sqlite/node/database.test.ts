import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { defineRelations, eq, sql } from "drizzle-orm"
import { blob, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { afterEach, describe, expect, test } from "vite-plus/test"

import { constraintViolationOf } from "../constraint.ts"
import { changedRows, isStaleRevision, nextRevision } from "../guards.ts"
import { nodeDatabase, type NodeDatabase } from "./database.ts"

const lists = sqliteTable("lists", {
  id: text().primaryKey(),
  name: text().notNull().unique(),
  revision: integer().notNull(),
})
const items = sqliteTable("items", {
  id: text().primaryKey(),
  listId: text("list_id")
    .notNull()
    .references(() => lists.id),
})
const values = sqliteTable("vals", {
  id: text().primaryKey(),
  text: text(),
  integer: integer(),
  real: real(),
  bytes: blob({ mode: "buffer" }),
  flag: integer({ mode: "boolean" }),
})
const relations = defineRelations({ lists, items }, (r) => ({
  lists: { items: r.many.items({ from: r.lists.id, to: r.items.listId }) },
}))

let db: NodeDatabase<typeof relations>

function open() {
  const file = new DatabaseSync(":memory:")
  file.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL);
    CREATE TABLE items (id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists (id));
    CREATE TABLE vals (id TEXT PRIMARY KEY, text TEXT, integer INTEGER, real REAL, bytes BLOB, flag INTEGER);
  `)
  db = nodeDatabase(file, { relations })
  return file
}

afterEach(() => db.close())

describe("nodeDatabase", () => {
  test("decodes values as D1 does", async () => {
    open()
    await db.insert(values).values([
      {
        id: "a",
        text: "ünï ✓",
        integer: 2 ** 53 - 1,
        real: 0.5,
        bytes: Buffer.from([0, 1, 254, 255]),
        flag: true,
      },
      { id: "b", text: null, integer: null, real: null, bytes: null, flag: false },
    ])
    const [a, b] = await db.select().from(values).orderBy(values.id)
    expect(a).toEqual({
      id: "a",
      text: "ünï ✓",
      integer: 2 ** 53 - 1,
      real: 0.5,
      bytes: Buffer.from([0, 1, 254, 255]),
      flag: true,
    })
    expect(Buffer.isBuffer(a?.bytes)).toBe(true)
    expect(b).toEqual({ id: "b", text: null, integer: null, real: null, bytes: null, flag: false })
  })

  test("reads an integer above 2^53 as a number, as D1 does", async () => {
    const file = open()
    file.exec("INSERT INTO vals (id, integer) VALUES ('big', 9007199254740993)")
    const [row] = await db.select({ integer: values.integer }).from(values)
    expect(typeof row?.integer).toBe("number")
  })

  test("returns numbers from raw SQL, as D1 does", async () => {
    open()
    await db.insert(lists).values({ id: "a", name: "A", revision: 1 })
    const [selected] = await db.select({ n: sql<number>`count(*)` }).from(lists)
    expect(selected).toEqual({ n: 1 })
    expect(await db.all(sql`SELECT 1 AS one, 2 AS two`)).toEqual([{ one: 1, two: 2 }])
    expect(await db.get(sql`SELECT 3 AS three`)).toEqual({ three: 3 })
    const [batched] = await db.batch([db.select({ n: sql<number>`1 + 1` }).from(lists)])
    expect(batched).toEqual([{ n: 2 }])
    const found = await db.query.lists.findFirst({ extras: { twice: sql<number>`2 * 2` } })
    expect(found?.twice).toBe(4)
  })

  test("runs relational queries", async () => {
    open()
    await db.batch([
      db.insert(lists).values({ id: "l", name: "List", revision: 1 }),
      db.insert(items).values([
        { id: "i1", listId: "l" },
        { id: "i2", listId: "l" },
      ]),
    ])
    const found = await db.query.lists.findFirst({ with: { items: true } })
    expect(found?.items.map((item) => item.id).toSorted()).toEqual(["i1", "i2"])
  })

  test("reports the rows a run changed", async () => {
    open()
    await db.insert(lists).values([
      { id: "a", name: "A", revision: 1 },
      { id: "b", name: "B", revision: 1 },
    ])
    expect(changedRows(await db.update(lists).set({ revision: 2 }).run())).toBe(2)
    const [result] = await db.batch([db.delete(lists).where(eq(lists.id, "a"))])
    expect(changedRows(result)).toBe(1)
  })

  test("rolls a batch back when a later statement fails", async () => {
    open()
    await db.insert(lists).values({ id: "a", name: "A", revision: 1 })
    const failing = db.batch([
      db.insert(lists).values({ id: "b", name: "B", revision: 1 }),
      db.insert(items).values({ id: "i", listId: "missing" }),
    ])
    const error = await failing.catch((problem: unknown) => problem)
    expect(constraintViolationOf(error)?.kind).toBe("foreign-key")
    expect(await db.select({ id: lists.id }).from(lists)).toEqual([{ id: "a" }])
  })

  test("aborts a batch on a stale revision, and commits on a fresh one", async () => {
    open()
    await db.insert(lists).values({ id: "a", name: "A", revision: 1 })
    const save = (revision: number, item: string) =>
      db.batch([
        db
          .update(lists)
          .set({ revision: nextRevision(lists.revision, revision) })
          .where(eq(lists.id, "a")),
        db.insert(items).values({ id: item, listId: "a" }),
      ])

    const stale = await save(7, "i1").catch((problem: unknown) => problem)
    const violation = constraintViolationOf(stale)
    expect(violation && isStaleRevision(violation, lists.revision)).toBe(true)
    await save(1, "i2")
    expect(await db.select({ id: items.id }).from(items)).toEqual([{ id: "i2" }])
    expect(await db.select({ revision: lists.revision }).from(lists)).toEqual([{ revision: 2 }])
  })

  test("skips a statement on changes() = 0", async () => {
    open()
    await db.insert(lists).values({ id: "a", name: "A", revision: 1 })
    const guarded = (revision: number, item: string) =>
      db.batch([
        db
          .update(lists)
          .set({ revision: sql`${lists.revision} + 1` })
          .where(sql`${lists.id} = 'a' AND ${lists.revision} = ${revision}`),
        db.run(sql`INSERT INTO items (id, list_id) SELECT ${item}, 'a' WHERE changes() = 1`),
      ])
    await guarded(7, "stale")
    await guarded(1, "fresh")
    expect(await db.select({ id: items.id }).from(items)).toEqual([{ id: "fresh" }])
  })

  test("takes the write lock for a batch only when a statement may write", async () => {
    const directory = mkdtempSync(join(tmpdir(), "app-kit-batch-"))
    const path = join(directory, "app.sqlite")
    const writer = new DatabaseSync(path)
    writer.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL); INSERT INTO lists VALUES ('a', 'A', 1)",
    )
    // Without a timeout, so a batch that wants the lock fails at once.
    db = nodeDatabase(new DatabaseSync(path, { timeout: 0 }), { relations })
    try {
      writer.exec("BEGIN IMMEDIATE; UPDATE lists SET revision = 2")
      const named = db.$with("named").as(db.select({ id: lists.id }).from(lists))
      const [rows, viaCte] = await db.batch([
        db.select({ revision: lists.revision }).from(lists),
        db.with(named).select().from(named),
      ])
      expect(rows).toEqual([{ revision: 1 }])
      expect(viaCte).toEqual([{ id: "a" }])
      const long = "x".repeat(300)
      for (const read of [
        "WITH replace AS (SELECT 1 AS n) SELECT n FROM replace",
        "WITH RECURSIVE a (n) AS NOT MATERIALIZED (SELECT 1), b AS (SELECT n FROM a) SELECT n FROM b",
        `WITH ${long}delete AS (SELECT 1 AS n) SELECT n FROM ${long}delete`,
      ]) {
        const [cte] = await db.batch([db.all(sql.raw(read))])
        expect(cte).toEqual([{ n: 1 }])
      }

      const reads = db.select({ id: lists.id }).from(lists)
      for (const other of [
        db.update(lists).set({ revision: 3 }),
        db.with(named).delete(lists).where(eq(lists.id, "select")),
        db.all(sql.raw(`WITH ${"x".repeat(252)}select AS (SELECT 1) DELETE FROM lists`)),
        // Not classified, so it counts as a write.
        db.all(sql`/* a comment */ SELECT 1`),
        db.all(sql`PRAGMA user_version`),
      ]) {
        const problem = await db.batch([reads, other]).catch((error: unknown) => error)
        expect(String(problem)).toContain("database is locked")
      }
    } finally {
      writer.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("has no transaction for callers", () => {
    open()
    // `void` marks a value only the type checker reads.
    // @ts-expect-error not part of the contract
    void db.transaction // oxlint-disable-line typescript/no-meaningless-void-operator
  })
})
