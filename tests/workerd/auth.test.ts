/**
 * The auth suite on workerd against D1, through `d1Database`, with the tables
 * made by the shipped migration. Storage is shared between tests here, so each
 * starts from no tables.
 */

import { d1Database } from "@axelekwall/app-kit/sqlite/d1"
import { applyD1Migrations } from "cloudflare:test"
import { env } from "cloudflare:workers"

import { describeAuth } from "../auth/suite.ts"

async function reset() {
  await env.AUTH.batch(
    ["sessions", "access_keys", "d1_migrations"].map((table) =>
      env.AUTH.prepare(`DROP TABLE IF EXISTS ${table}`),
    ),
  )
}

describeAuth("D1", async () => {
  await reset()
  await applyD1Migrations(env.AUTH, env.AUTH_MIGRATIONS)
  return { db: d1Database(env.AUTH), dispose: reset }
})
