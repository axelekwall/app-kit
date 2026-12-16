/**
 * The auth suite on `node:sqlite`, through `nodeDatabase`, with the tables
 * made by the shipped migration. The same suite runs on workerd against D1 in
 * `tests/workerd/auth.test.ts`.
 */

import { join } from "node:path"

import { readMigrations } from "@axelekwall/app-kit/sqlite/node"
import { temporaryDatabase } from "@axelekwall/app-kit/testing"

import { describeAuth } from "./auth/suite.ts"

const MIGRATIONS = readMigrations(join(import.meta.dirname, "../migrations/auth"))

describeAuth("node:sqlite", async () => {
  const database = temporaryDatabase(MIGRATIONS)
  return { db: database.db, dispose: async () => database.dispose() }
})
