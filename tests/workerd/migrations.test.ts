/**
 * The fixture folder applied by the plugin's `applyD1Migrations`, which writes
 * `d1_migrations` as `cf` does, against what app-kit's Node applier writes for
 * the same folder; and `migrationsBefore` used for a migration test.
 */

import { migrationsBefore } from "@axelekwall/app-kit/sqlite"
import { applyD1Migrations } from "cloudflare:test"
import { env } from "cloudflare:workers"
import { expect, test } from "vite-plus/test"

async function reset() {
  await env.MIGRATED.batch(
    ["item", "list", "__new_list", "d1_migrations"].map((table) =>
      env.MIGRATED.prepare(`DROP TABLE IF EXISTS ${table}`),
    ),
  )
}

test("D1 and the Node applier keep the same bookkeeping for one folder", async () => {
  await reset()
  await applyD1Migrations(env.MIGRATED, env.TEST_MIGRATIONS)
  const names = await env.MIGRATED.prepare("SELECT name FROM d1_migrations ORDER BY id").all()
  expect(names.results.map((row) => row.name)).toEqual(env.NODE_BOOKKEEPING.names)
  const columns = await env.MIGRATED.prepare("PRAGMA table_info(d1_migrations)").all()
  expect(columns.results).toEqual(env.NODE_BOOKKEEPING.columns)
  await reset()
})

test("a migration test applies the migrations before one, seeds, then applies the rest", async () => {
  await reset()
  const { before, from } = migrationsBefore(env.TEST_MIGRATIONS, "20261202000000_items")
  expect(before.map((migration) => migration.name)).toEqual(["20261201000000_init/migration.sql"])
  await applyD1Migrations(env.MIGRATED, before)
  await env.MIGRATED.prepare("INSERT INTO list VALUES ('l', 'kept')").run()
  // The next migration rebuilds list through __new_list; the seeded row survives it.
  await applyD1Migrations(env.MIGRATED, [...before, ...from])
  const lists = await env.MIGRATED.prepare("SELECT name, note FROM list").all()
  expect(lists.results).toEqual([{ name: "kept", note: null }])
  await reset()
})
