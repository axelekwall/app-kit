import { existsSync } from "node:fs"

import { sql } from "drizzle-orm"
import { expect, test } from "vite-plus/test"

import { D1_LIMITS } from "../sqlite/limits.ts"
import { temporaryDatabase } from "./database.ts"

const NOTE = {
  name: "20260101000001_note/migration.sql",
  sql: "CREATE TABLE note (id text PRIMARY KEY NOT NULL, body text NOT NULL);",
}

test("a temporary database is migrated, shared between connections, and removed", async () => {
  const database = temporaryDatabase([NOTE])
  await database.db.run(sql`INSERT INTO note VALUES ('n1', 'x')`)
  expect(await database.connect().all(sql`SELECT id FROM note`)).toEqual([{ id: "n1" }])
  database.dispose()
  expect(existsSync(database.path)).toBe(false)
})

/** Statements D1 refuses for their size, by the limit each is one over. */
const OVER = {
  variables: sql`SELECT ${sql.join(
    Array.from({ length: D1_LIMITS.variableNumber + 1 }, () => sql`${1}`),
    sql`, `,
  )}`,
  statement: sql.raw(`SELECT '${"x".repeat(D1_LIMITS.sqlLength)}'`),
  value: sql.raw(`SELECT zeroblob(${D1_LIMITS.length + 1})`),
}

test.each(Object.entries(OVER))("a temporary database refuses too large a %s", async (_, over) => {
  // As a helper passes on an option its caller left out.
  const options = { limits: undefined } as unknown as Record<string, never>
  const database = temporaryDatabase([NOTE], options)
  try {
    for (const db of [database.db, database.connect()]) {
      await expect(async () => db.all(over)).rejects.toThrow()
    }
  } finally {
    database.dispose()
  }
})

test("a temporary database keeps SQLite's limits when asked", async () => {
  const database = temporaryDatabase([NOTE], { limits: {} })
  try {
    for (const over of Object.values(OVER)) expect(await database.db.all(over)).toHaveLength(1)
  } finally {
    database.dispose()
  }
})
