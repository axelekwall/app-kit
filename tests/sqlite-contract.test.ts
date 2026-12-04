/**
 * The behaviour suite on `node:sqlite`, through `nodeDatabase`. The same suite
 * runs on workerd against D1 in `tests/workerd/`.
 */

import { DatabaseSync } from "node:sqlite"

import { nodeDatabase } from "@axelekwall/app-kit/sqlite/node"
import { describeDatabaseContract } from "@axelekwall/app-kit/sqlite/testing"

describeDatabaseContract("node:sqlite", async () => {
  const file = new DatabaseSync(":memory:")
  file.exec("PRAGMA foreign_keys = ON")
  return {
    db: nodeDatabase(file),
    exec: async (statements) => {
      for (const statement of statements) file.exec(statement)
    },
    limitsBoundParameters: false,
    dispose: async () => file.close(),
  }
})
