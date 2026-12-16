/**
 * The auth module's behaviour suite: the store, the middleware, the routes and
 * the whole flow, run on Node against `node:sqlite` (`tests/auth.test.ts`) and
 * on workerd against D1 (`tests/workerd/auth.test.ts`). Both make the tables
 * from the SQL the package ships in `migrations/auth/`.
 */

import { afterEach, describe } from "vite-plus/test"

import type { AppDatabase } from "../../src/sqlite/index.ts"
import { additionsTests } from "./additions.ts"
import { flowTests } from "./flow.ts"
import { middlewareTests } from "./middleware.ts"
import { routesTests } from "./routes.ts"
import { storeTests } from "./store.ts"

export interface AuthTestDatabase {
  /** A database with the auth tables and no rows. */
  readonly db: AppDatabase
  dispose(): Promise<void>
}

/**
 * Runs the suite on `target`. `open` gives each test its own empty database;
 * a test that sets up twice, as a rotation does, gets the same one again.
 */
export function describeAuth(target: string, open: () => Promise<AuthTestDatabase>): void {
  let current: Promise<AuthTestDatabase> | undefined
  const database = async () => (await (current ??= open())).db

  describe(`the auth module on ${target}`, () => {
    afterEach(async () => {
      const opened = current
      current = undefined
      await (await opened)?.dispose()
    })
    describe("store", () => storeTests(database))
    describe("middleware", () => middlewareTests(database))
    describe("routes", () => routesTests(database))
    describe("flow", () => flowTests(database))
    describe("additions", () => additionsTests(database))
  })
}
