/**
 * The behaviour suite an `AppDatabase` must pass, run on workerd against D1 and
 * on Node against `node:sqlite`, so the two targets cannot drift apart. Apps
 * run it the same way for their own adapters' setup.
 */

import { eq, sql } from "drizzle-orm"
import { blob, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"

import { constraintViolationOf, type ConstraintKind } from "../constraint.ts"
import type { AppDatabase } from "../database.ts"
import { changedRows, isStaleRevision, nextRevision } from "../guards.ts"
import { chunkRows } from "../limits.ts"

export interface DatabaseUnderTest {
  /** A database with none of the suite's tables. */
  readonly db: AppDatabase
  /** Runs raw statements, for creating and dropping the suite's tables. */
  exec(statements: readonly string[]): Promise<void>
  /** Whether the target enforces D1's limit of 100 bound parameters. */
  readonly limitsBoundParameters: boolean
  dispose(): Promise<void>
}

/** The suite's tables, created before each test. */
export const CONTRACT_SCHEMA: readonly string[] = [
  `CREATE TABLE contract_lists (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL
  )`,
  `CREATE TABLE contract_items (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES contract_lists (id),
    qty INTEGER NOT NULL CHECK (qty >= 0)
  )`,
  "CREATE UNIQUE INDEX contract_items_double_qty ON contract_items (qty * 2)",
  `CREATE TABLE contract_values (
    id TEXT PRIMARY KEY,
    text TEXT,
    integer INTEGER,
    real REAL,
    bytes BLOB,
    flag INTEGER
  )`,
]

/** Drops the suite's tables, children first. */
export const CONTRACT_TEARDOWN: readonly string[] = [
  "DROP TABLE IF EXISTS contract_items",
  "DROP TABLE IF EXISTS contract_lists",
  "DROP TABLE IF EXISTS contract_values",
]

const lists = sqliteTable("contract_lists", {
  id: text().primaryKey(),
  slug: text().notNull(),
  revision: integer().notNull(),
})
const items = sqliteTable("contract_items", {
  id: text().primaryKey(),
  listId: text("list_id").notNull(),
  qty: integer().notNull(),
})
const values = sqliteTable("contract_values", {
  id: text().primaryKey(),
  text: text(),
  integer: integer(),
  real: real(),
  bytes: blob({ mode: "buffer" }),
  flag: integer({ mode: "boolean" }),
})

/** The violation `attempt` fails with, as `{ kind, target }`. */
async function violation(attempt: Promise<unknown>) {
  const problem = await attempt.then(
    () => new Error("expected a constraint violation"),
    (error: unknown) => error,
  )
  const found = constraintViolationOf(problem)
  if (!found) throw problem
  return { kind: found.kind, target: found.target }
}

/** The messages of an error and its causes; Drizzle puts the driver's error in `cause`. */
function errorText(problem: unknown): string {
  const messages: string[] = []
  for (let current = problem; current instanceof Error; current = current.cause) {
    messages.push(current.message)
  }
  return messages.join("\n")
}

/**
 * Declares the suite for one target. An app inlines app-kit in Vitest
 * (`test.server.deps.inline: ["@axelekwall/app-kit"]`), so this module and the
 * app's tests share one Vitest.
 */
export function describeDatabaseContract(
  name: string,
  create: () => Promise<DatabaseUnderTest>,
): void {
  try {
    describeSuite(name, create)
  } catch (error) {
    // This module reached a Vitest instance with no runner state. Either Vitest loaded it from
    // node_modules, outside its own module graph, or the runner was set up in another Vitest
    // instance than the one this module imports: two peer variants installed, or a global
    // vite-plus running its own Vitest.
    if (error instanceof TypeError && error.message.includes("reading 'config'")) {
      throw new Error(
        [
          "describeDatabaseContract: Vitest has no runner state for this suite. Check, in order:",
          '- the `test` block of vite.config.ts has `server: { deps: { inline: ["@axelekwall/app-kit"] } }`;',
          '- `pnpm why vitest` shows one Vitest: the catalog\'s `vite` must be the `@voidzero-dev/vite-plus-core` that its `vite-plus` depends on (`pnpm view vite-plus@<version> dependencies.vite`), and the `vite@*` override `"catalog:"`;',
          "- `vp test` runs the project's own vite-plus: run it through `vp run`, not a global vite-plus installed from npm.",
        ].join("\n"),
        { cause: error },
      )
    }
    throw error
  }
}

function describeSuite(name: string, create: () => Promise<DatabaseUnderTest>): void {
  describe(`the database contract on ${name}`, () => {
    let target: DatabaseUnderTest | undefined
    let db: AppDatabase

    beforeEach(async () => {
      target = await create()
      db = target.db
      await target.exec(CONTRACT_SCHEMA)
      await db.insert(lists).values({ id: "l1", slug: "one", revision: 1 })
      await db.insert(items).values({ id: "i1", listId: "l1", qty: 1 })
    })

    const underTest = () => {
      if (!target) throw new Error("the database under test was not created")
      return target
    }

    afterEach(async () => {
      await target?.dispose()
      target = undefined
    })

    const listIds = async () =>
      (await db.select({ id: lists.id }).from(lists).orderBy(lists.id)).map((row) => row.id)

    describe("values", () => {
      test("round-trip text, integers, reals, bytes, booleans and null", async () => {
        await db.insert(values).values([
          {
            id: "a",
            text: "ünï ✓",
            integer: 2 ** 53 - 1,
            real: 0.5,
            bytes: new Uint8Array([0, 1, 254, 255]) as never,
            flag: true,
          },
          { id: "b", text: null, integer: null, real: null, bytes: null, flag: false },
        ])
        const [a, b] = await db.select().from(values).orderBy(values.id)
        expect({ ...a, bytes: a?.bytes && [...a.bytes] }).toEqual({
          id: "a",
          text: "ünï ✓",
          integer: 2 ** 53 - 1,
          real: 0.5,
          bytes: [0, 1, 254, 255],
          flag: true,
        })
        expect(a?.bytes).toBeInstanceOf(Uint8Array)
        expect(b).toEqual({
          id: "b",
          text: null,
          integer: null,
          real: null,
          bytes: null,
          flag: false,
        })
      })

      test("return numbers from raw SQL and for integers above 2^53", async () => {
        await underTest().exec([
          "INSERT INTO contract_values (id, integer) VALUES ('big', 9007199254740993)",
        ])
        const [row] = await db
          .select({ integer: values.integer, count: sql<number>`count(*) OVER ()` })
          .from(values)
        expect(typeof row?.integer).toBe("number")
        expect(row?.count).toBe(1)
      })
    })

    describe("constraint violations", () => {
      const failing: Record<ConstraintKind, [string, (db: AppDatabase) => Promise<unknown>]> = {
        unique: [
          "contract_lists.slug",
          (db) => db.insert(lists).values({ id: "l2", slug: "one", revision: 1 }),
        ],
        "primary-key": [
          "contract_lists.id",
          (db) => db.insert(lists).values({ id: "l1", slug: "two", revision: 1 }),
        ],
        "foreign-key": ["", (db) => db.insert(items).values({ id: "i2", listId: "none", qty: 3 })],
        check: ["qty >= 0", (db) => db.insert(items).values({ id: "i2", listId: "l1", qty: -1 })],
        "not-null": [
          "contract_items.qty",
          (db) =>
            db.run(sql`INSERT INTO contract_items (id, list_id, qty) VALUES ('i2', 'l1', NULL)`),
        ],
      }

      test.each(Object.keys(failing) as ConstraintKind[])("%s, as one statement", async (kind) => {
        const [expected, attempt] = failing[kind]
        expect(await violation(attempt(db))).toEqual({ kind, target: expected })
      })

      test.each(Object.keys(failing) as ConstraintKind[])(
        "%s, as a later statement in a batch, rolls the batch back",
        async (kind) => {
          const [expected] = failing[kind]
          const statements = {
            unique: db.insert(lists).values({ id: "l2", slug: "one", revision: 1 }),
            "primary-key": db.insert(lists).values({ id: "l1", slug: "two", revision: 1 }),
            "foreign-key": db.insert(items).values({ id: "i2", listId: "none", qty: 3 }),
            check: db.insert(items).values({ id: "i2", listId: "l1", qty: -1 }),
            "not-null": db.run(
              sql`INSERT INTO contract_items (id, list_id, qty) VALUES ('i2', 'l1', NULL)`,
            ),
          }[kind]
          const batch = db.batch([
            db.insert(lists).values({ id: "l3", slug: "three", revision: 1 }),
            statements,
          ])
          expect(await violation(batch)).toEqual({ kind, target: expected })
          expect(await listIds()).toEqual(["l1"])
        },
      )

      test("names the index of a unique expression", async () => {
        const attempt = db.insert(items).values({ id: "i2", listId: "l1", qty: 1 })
        expect(await violation(attempt)).toEqual({
          kind: "unique",
          target: "index 'contract_items_double_qty'",
        })
      })

      test("roll a batch back when its first statement fails", async () => {
        const batch = db.batch([
          db.insert(lists).values({ id: "l1", slug: "again", revision: 1 }),
          db.insert(lists).values({ id: "l4", slug: "four", revision: 1 }),
        ])
        expect((await violation(batch)).kind).toBe("primary-key")
        expect(await listIds()).toEqual(["l1"])
      })
    })

    describe("guarded batches", () => {
      const save = (id: string, revision: number, item: string) =>
        db.batch([
          db
            .update(lists)
            .set({ revision: nextRevision(lists.revision, revision) })
            .where(eq(lists.id, id)),
          db.insert(items).values({ id: item, listId: "l1", qty: 5 }),
        ])

      test("a stale revision aborts the batch as a stale not-null violation", async () => {
        const problem = await save("l1", 7, "i2").catch((error: unknown) => error)
        const found = constraintViolationOf(problem)
        expect(found && isStaleRevision(found, lists.revision)).toBe(true)
        expect(await db.select({ id: items.id }).from(items)).toEqual([{ id: "i1" }])
      })

      test("a fresh revision commits the batch", async () => {
        await save("l1", 1, "i2")
        expect(await db.select({ revision: lists.revision }).from(lists)).toEqual([{ revision: 2 }])
        expect(await db.select({ id: items.id }).from(items).orderBy(items.id)).toEqual([
          { id: "i1" },
          { id: "i2" },
        ])
      })

      test("a missing row changes nothing and does not abort", async () => {
        await save("absent", 1, "i2")
        expect(await db.select({ revision: lists.revision }).from(lists)).toEqual([{ revision: 1 }])
        expect(await db.select({ id: items.id }).from(items).orderBy(items.id)).toEqual([
          { id: "i1" },
          { id: "i2" },
        ])
      })

      test("changes() = 1 skips a statement after a stale write and runs it after a fresh one", async () => {
        const guarded = (revision: number, item: string) =>
          db.batch([
            db
              .update(lists)
              .set({ revision: sql`${lists.revision} + 1` })
              .where(sql`${lists.id} = 'l1' AND ${lists.revision} = ${revision}`),
            db.run(
              sql`INSERT INTO contract_items (id, list_id, qty) SELECT ${item}, 'l1', 6 WHERE changes() = 1`,
            ),
          ])
        await guarded(7, "stale")
        await guarded(1, "fresh")
        expect(await db.select({ id: items.id }).from(items).orderBy(items.id)).toEqual([
          { id: "fresh" },
          { id: "i1" },
        ])
      })

      test("changedRows reads a run's count, alone and in a batch", async () => {
        await db.insert(lists).values({ id: "l2", slug: "two", revision: 1 })
        expect(changedRows(await db.update(lists).set({ revision: 3 }).run())).toBe(2)
        const [result] = await db.batch([db.delete(items).where(eq(items.id, "i1"))])
        expect(changedRows(result)).toBe(1)
      })
    })

    describe("bound parameters", () => {
      const rows = Array.from({ length: 40 }, (_, index) => ({
        id: `m${index}`,
        slug: `s${index}`,
        revision: 1,
      }))

      test("a multi-row insert over 100 fails where the target limits them", async () => {
        const insert = db.insert(lists).values(rows)
        if (underTest().limitsBoundParameters) {
          const problem = await insert.then(
            () => new Error("expected the insert to fail"),
            (error: unknown) => error,
          )
          expect(errorText(problem)).toMatch(/too many SQL variables/)
        } else {
          await insert
        }
      })

      test("chunked inserts stay within the limit everywhere", async () => {
        const chunks = chunkRows(rows, 3)
        const [first, ...rest] = chunks.map((chunk) => db.insert(lists).values(chunk))
        if (!first) throw new Error("no chunks")
        await db.batch([first, ...rest])
        expect(await listIds()).toHaveLength(41)
      })
    })
  })
}
