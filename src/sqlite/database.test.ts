// `void` marks a value only the type checker reads; without it the statement is an unused
// expression.
/* oxlint-disable typescript/no-meaningless-void-operator */

import { DatabaseSync } from "node:sqlite"

import { defineRelations, eq } from "drizzle-orm"
import { drizzle as d1 } from "drizzle-orm/d1"
import { drizzle as nodeSqlite } from "drizzle-orm/node-sqlite"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { drizzle as proxy } from "drizzle-orm/sqlite-proxy"
import { describe, expect, test } from "vite-plus/test"

import { constraintViolationOf } from "./constraint.ts"
import type { AppDatabase } from "./database.ts"
import { isStaleRevision, nextRevision } from "./guards.ts"

const lists = sqliteTable("lists", {
  id: text().primaryKey(),
  revision: integer().notNull(),
})
const items = sqliteTable("items", { id: text().primaryKey(), listId: text().notNull() })
const relations = defineRelations({ lists, items }, (r) => ({
  lists: { items: r.many.items({ from: r.lists.id, to: r.items.listId }) },
}))

// What these hold is checked by the type checker; the tests only build the databases.
describe("AppDatabase", () => {
  const executors = { get: async () => undefined, all: async () => [], run: async () => ({}) }

  test("holds D1's and the proxy's databases, without transaction", () => {
    const databases: AppDatabase[] = [d1({} as never), proxy(executors)]

    async function shared(db: AppDatabase) {
      const [rows] = await db.batch([
        db.update(lists).set({ revision: 2 }).returning({ revision: lists.revision }),
      ])
      const revision: number | undefined = rows[0]?.revision
      // @ts-expect-error interactive transactions are not part of the contract
      void db.transaction
      return revision
    }
    void shared
    void databases
  })

  test("types relational queries and mixed batches", () => {
    const databases: AppDatabase<typeof relations>[] = [
      d1({} as never, { relations }),
      proxy(executors, { relations }),
    ]

    async function shared(db: AppDatabase<typeof relations>) {
      const found = await db.query.lists.findMany({ with: { items: true } })
      const count: number | undefined = found[0]?.items.length
      const [selected] = await db.batch([
        db.select().from(lists),
        db.insert(lists).values({ id: "x", revision: 1 }),
      ])
      const id: string | undefined = selected[0]?.id
      return [count, id]
    }
    void shared
    void databases
  })

  test("does not hold the synchronous node-sqlite driver", () => {
    // @ts-expect-error its queries run before they are awaited, and it has no batch
    const db: AppDatabase = nodeSqlite({ client: new DatabaseSync(":memory:") })
    void db
  })
})

describe("nextRevision", () => {
  function database() {
    const file = new DatabaseSync(":memory:")
    file.exec("CREATE TABLE lists (id TEXT PRIMARY KEY, revision INTEGER NOT NULL)")
    file.exec("INSERT INTO lists VALUES ('a', 1)")
    return { file, db: nodeSqlite({ client: file }) }
  }

  test("increments a fresh revision", () => {
    const { file, db } = database()
    db.update(lists)
      .set({ revision: nextRevision(lists.revision, 1) })
      .where(eq(lists.id, "a"))
      .run()
    expect(file.prepare("SELECT revision FROM lists").get()).toEqual({ revision: 2 })
  })

  test("fails a stale one as a not-null violation on the column", () => {
    const { file, db } = database()
    let problem: unknown
    try {
      db.update(lists)
        .set({ revision: nextRevision(lists.revision, 7) })
        .where(eq(lists.id, "a"))
        .run()
    } catch (error) {
      problem = error
    }
    const violation = constraintViolationOf(problem)
    expect(violation && isStaleRevision(violation, lists.revision)).toBe(true)
    expect(file.prepare("SELECT revision FROM lists").get()).toEqual({ revision: 1 })
  })
})
