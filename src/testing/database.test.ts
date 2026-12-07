import { existsSync } from "node:fs"

import { sql } from "drizzle-orm"
import { expect, test } from "vite-plus/test"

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
