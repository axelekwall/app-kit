/**
 * The table `cf d1 migrations apply` and the Vitest plugin's
 * `applyD1Migrations` record applied migrations in. The Node applier writes
 * the same table, so a file moves between D1 and Node with its history.
 */
export const MIGRATIONS_TABLE = "d1_migrations"

/**
 * The order `cf` and the Vitest plugin apply migrations in, for names relative
 * to the migrations folder such as `20261201154432_init/migration.sql`. Path
 * segments compare one by one, each by the integer before its first `_` and
 * then as strings; a name with fewer segments sorts first.
 */
export function compareMigrationNames(a: string, b: string): number {
  const aSegments = a.split("/")
  const bSegments = b.split("/")
  const shared = Math.min(aSegments.length, bSegments.length)
  for (let index = 0; index < shared; index++) {
    const order = compareSegments(aSegments[index] ?? "", bSegments[index] ?? "")
    if (order !== 0) return order
  }
  return aSegments.length - bSegments.length
}

function compareSegments(a: string, b: string): number {
  const aNumber = leadingNumber(a)
  const bNumber = leadingNumber(b)
  if (aNumber !== bNumber) {
    if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber - bNumber
    if (Number.isFinite(aNumber)) return -1
    if (Number.isFinite(bNumber)) return 1
  }
  return a < b ? -1 : a > b ? 1 : 0
}

function leadingNumber(segment: string): number {
  return Number.parseInt(segment.split("_")[0] ?? "", 10)
}

/**
 * Splits migrations at `name`, for a test of one migration: apply `before`,
 * seed rows in every table it touches, apply `from` (which starts with that
 * migration), and count the rows. `name` is the migration's full name or its
 * folder. Works on any list with names, such as the Vitest plugin's
 * `D1Migration[]`, and keeps its order.
 */
export function migrationsBefore<T extends { readonly name: string }>(
  migrations: readonly T[],
  name: string,
): { before: T[]; from: T[] } {
  const index = migrations.findIndex(
    (migration) => migration.name === name || migration.name.split("/")[0] === name,
  )
  if (index === -1) throw new Error(`No migration named ${name}`)
  return { before: migrations.slice(0, index), from: migrations.slice(index) }
}
