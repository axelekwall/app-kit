/**
 * The behaviour suite on `node:sqlite`, through `nodeDatabase`, with SQLite's
 * own limits and with D1's. The same suite runs on workerd against D1 in
 * `tests/workerd/`.
 */

import { DatabaseSync } from "node:sqlite"

import { D1_LIMITS } from "@axelekwall/app-kit/sqlite"
import { nodeDatabase } from "@axelekwall/app-kit/sqlite/node"
import { describeDatabaseContract } from "@axelekwall/app-kit/sqlite/testing"

for (const [name, limits] of [
  ["node:sqlite", {}],
  ["node:sqlite with D1's limits", D1_LIMITS],
] as const) {
  describeDatabaseContract(name, async () => {
    const file = new DatabaseSync(":memory:")
    file.exec("PRAGMA foreign_keys = ON")
    return {
      db: nodeDatabase(file, { limits }),
      exec: async (statements) => {
        for (const statement of statements) file.exec(statement)
      },
      limitsBoundParameters: limits === D1_LIMITS,
      dispose: async () => file.close(),
    }
  })
}
