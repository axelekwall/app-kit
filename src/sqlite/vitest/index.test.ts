import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vite-plus/test"

import { d1TestMigrations } from "./index.ts"

let project: string
beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "app-kit-vitest-"))
})
afterEach(async () => {
  await rm(project, { recursive: true, force: true })
})

test("reads Drizzle Kit's folders in cf's order, named as cf names them", async () => {
  for (const folder of ["20261202000000_more", "20261201000000_init"]) {
    await mkdir(join(project, "db", folder), { recursive: true })
    await writeFile(join(project, "db", folder, "migration.sql"), `CREATE TABLE t_${folder} (x);`)
  }
  const migrations = await d1TestMigrations(project, "db")
  expect(migrations.map((migration) => migration.name)).toEqual([
    "20261201000000_init/migration.sql",
    "20261202000000_more/migration.sql",
  ])
})

test("throws on a folder it finds no migrations in, flat files included", async () => {
  await mkdir(join(project, "migrations"))
  await writeFile(join(project, "migrations", "0001_init.sql"), "CREATE TABLE t (x);")
  await expect(d1TestMigrations(project)).rejects.toThrow(
    "No migrations in migrations/*/migration.sql",
  )
})
