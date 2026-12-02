/**
 * The config side of an app's workerd tests: the migrations for
 * `vite.config.ts`, read as `cf` applies them. Node only, in the config.
 */

import { readD1Migrations, type D1Migration } from "@cloudflare/vitest-plugin"

/**
 * The app's migrations for a Miniflare binding, which tests apply with the
 * plugin's `applyD1Migrations(env.DB, env.TEST_MIGRATIONS)`. Reads
 * `<dir>/*\/migration.sql` under `projectPath`, the layout Drizzle Kit 1.0
 * writes, and throws when it finds none: the plugin returns an empty list for
 * a layout it does not read, and every test would then run without a schema.
 */
export async function d1TestMigrations(
  projectPath: string,
  dir = "migrations",
): Promise<D1Migration[]> {
  const folder = dir.replace(/\/+$/, "")
  const migrations = await readD1Migrations({
    projectPath,
    migrationsDir: folder,
    migrationsPattern: `${folder}/*/migration.sql`,
  })
  if (migrations.length === 0) {
    throw new Error(
      `No migrations in ${folder}/*/migration.sql under ${projectPath}: each migration is a folder holding migration.sql.`,
    )
  }
  return migrations
}
