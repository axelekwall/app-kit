import { expect, test } from "vite-plus/test"

import { migrationsBefore } from "./migrations.ts"

test("migrationsBefore splits at a migration's name or folder", () => {
  const migrations = [
    { name: "1_a/migration.sql" },
    { name: "2_b/migration.sql" },
    { name: "3_c/migration.sql" },
  ]
  expect(migrationsBefore(migrations, "2_b")).toEqual({
    before: [{ name: "1_a/migration.sql" }],
    from: [{ name: "2_b/migration.sql" }, { name: "3_c/migration.sql" }],
  })
  expect(migrationsBefore(migrations, "3_c/migration.sql").before).toHaveLength(2)
  expect(() => migrationsBefore(migrations, "4_d")).toThrow("No migration named 4_d")
})
