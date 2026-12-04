/**
 * The behaviour suite on workerd against D1, through `d1Database`. The binding
 * is a local D1 database the Vitest project's Miniflare options declare.
 */

import { d1Database } from "@axelekwall/app-kit/sqlite/d1"
import { CONTRACT_TEARDOWN, describeDatabaseContract } from "@axelekwall/app-kit/sqlite/testing"
import { env } from "cloudflare:workers"

async function exec(statements: readonly string[]) {
  await env.DB.batch(statements.map((statement) => env.DB.prepare(statement)))
}

describeDatabaseContract("D1", async () => {
  // Storage is shared between tests here, so each starts from no tables.
  await exec(CONTRACT_TEARDOWN)
  return {
    db: d1Database(env.DB),
    exec,
    limitsBoundParameters: true,
    dispose: () => exec(CONTRACT_TEARDOWN),
  }
})
