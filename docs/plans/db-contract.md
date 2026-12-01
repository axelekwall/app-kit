# The database contract and the migration standard

The design for issue #17: one database contract for D1 on Workers and `node:sqlite` in the
standalone image, and one standard for migrations. It belongs to the v0.2 Workers direction
(#16). This document is the design phase only. Implementation starts after #16 (pnpm, Vite+,
the build step, `worker.yml`) is merged and the owner has read this.

The facts below were checked on 2026-12-01 against `cf` 1.0.0-rc.6, Drizzle ORM and Drizzle
Kit 1.0.0-rc.6, `@cloudflare/vitest-plugin` 1.10.0 (workerd 1.20261127.1, Miniflare
5.20261127.0-beta), Node 26.13.1 (`node:sqlite`, SQLite 3.54.1) and Vitest 5.1.2. Each fact
is labelled with how it was established:

- **ran:** reproduced in a spike. "workerd" means local workerd through Miniflare, not the
  D1 service.
- **source:** read in the installed package's code.
- **docs:** Cloudflare's documentation only.

No fact here was checked against a remote D1 database. Creating one is an external action,
so the remote checks are listed under open questions.

## What differs from the issue

Five findings change the issue's text. The design below follows the findings.

1. **Drizzle Kit 1.0 names folders by timestamp, not by number** (ran). `drizzle-kit generate`
   writes `migrations/20261201154432_init/migration.sql` with a `snapshot.json` beside it, and
   1.0 rc has no option to choose another prefix (source: the config type has no
   `migrations.prefix`). The prefix has one-second resolution: two migrations generated in the
   same second got the same prefix, and only their names ordered them.
2. **`--pattern` needs `--dir`** (ran). `cf d1 migrations apply <id> --pattern
   'migrations/*/migration.sql'` fails with "You have set --pattern … but have not set --dir".
   The working command is `cf d1 migrations apply <database-id> --dir migrations --pattern
   'migrations/*/migration.sql'`. `cf` reads neither setting from `cloudflare.config.ts`
   (source: the apply handler only reads the flags). Without `--pattern`, `cf` applies nothing
   and prints a hint (ran). `<database-id>` must be a UUID v4 or 32 hex characters, not a
   name. In a non-interactive shell `cf` answers its own confirmation prompt with yes (ran).
3. **`readD1Migrations(path)` silently returns `[]` for the folder layout** (ran). The string
   form hard-codes `*.sql`. The object form works: `readD1Migrations({ projectPath,
   migrationsDir: "migrations", migrationsPattern: "migrations/*/migration.sql" })`.
4. **The bookkeeping table holds names only** (source, ran). It records no hash, so neither
   target can see that an applied migration was edited afterwards. bikestack and homeflow
   refuse such a database today. That check moves to CI (see "The migration check").
5. **A Kit table rebuild on D1 silently deletes the children of the rebuilt table** (ran,
   workerd). The issue says such a rebuild "can fail or cascade-delete rows". The spikes show
   exactly when each happens, and that `PRAGMA defer_foreign_keys` alone fixes neither case.
   See "Foreign keys in migrations".

## Verified facts

### The bookkeeping table

`cf` 1.0.0-rc.6 and `applyD1Migrations` in `@cloudflare/vitest-plugin` 1.10.0 create the
same table (source; ran on both):

```sql
CREATE TABLE IF NOT EXISTS "d1_migrations"(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);
```

- `name` is the file's path relative to `--dir`, with `/` separators:
  `20261201154432_init/migration.sql` (ran). Cloudflare documents the same rule (docs).
- `applied_at` is SQLite's `CURRENT_TIMESTAMP`: UTC text, `2026-12-01 15:45:07` (ran).
- Pending is the set difference between the files found and the names in the table, by name
  only (source). A file whose name sorts before an applied one is still applied.
- Files are sorted per path segment: by the integer before the first `_`, then by string
  (source, `cf` and the plugin).
- Each migration is applied together with its `INSERT INTO d1_migrations (name)`:
  - `applyD1Migrations` sends the file's statements and the insert as one `db.batch` (source).
  - `cf --local` splits the file and the insert into one batch call (source). A migration
    whose second statement failed left neither its table nor its row (ran).
  - `cf` without `--local` sends the file and the insert as one `query` call to the D1 HTTP
    API (source). Whether that call is atomic is not verified.
- Both splitters keep `--> statement-breakpoint` as a leading SQL comment on the next
  statement, which is harmless (ran).
- A prototype Node applier (below) run on a copy of the database `cf --local` had migrated
  found both migrations applied and changed nothing (ran). A fresh database migrated by it
  got byte-identical names.

### Drizzle 1.0 drivers

- **D1** (`drizzle-orm/d1`): `DrizzleD1Database` extends `SQLiteAsyncDatabase<'async', …>`
  and has `batch` (source). `db.transaction()` fails on D1 at `begin`: "To execute a
  transaction, please use the state.storage.transaction() … APIs instead of the SQL BEGIN
  TRANSACTION" (ran, workerd).
- **`node:sqlite`** (`drizzle-orm/node-sqlite`): it has **no `batch`** (source; ran:
  `db.batch is not a function`). It runs in Drizzle's `'sync'` mode, and `db.run(sql)`
  executes when called, before it is awaited or handed to a batch (ran: an un-awaited
  `db.run` inserted its row). Its `transaction()` issues `begin`/`commit` around a
  synchronous callback. It cannot carry the batch contract.
- **Proxy** (`drizzle-orm/sqlite-proxy`): 1.0 changed its shape to an executors object,
  `{ get, all, run, batch }`, with a `rowMode` of `array` or `object` per call (source).
  Queries stay lazy until awaited or batched (ran). A batch callback over `node:sqlite` that
  wraps the items in `BEGIN IMMEDIATE … COMMIT` passed the same probe as D1 (ran).
- **One type for both** (ran, `tsc` 5.9): this typechecks against both `drizzle-orm/d1` and
  `drizzle-orm/sqlite-proxy`, and `db.transaction` is a type error on it:

  ```ts
  type AppDatabase<R extends AnyRelations = EmptyRelations> =
    Omit<SQLiteAsyncDatabase<"async", unknown, R>, "transaction"> & { batch: Batch }
  ```

### Batches and conditional writes

The same probe ran against D1 in workerd and against the proxy adapter over `node:sqlite`,
with identical outcomes:

- A failing statement anywhere in a batch rolls back the whole batch (ran both; docs for D1).
- A guarded `UPDATE … WHERE id = ? AND revision = ?` that matches no row is not an error. The
  rest of the batch commits (ran both). A stale guard therefore does not stop a batch by
  itself.
- Two ways to make the rest of a batch depend on the guard, both ran on both targets:
  - **Abort:** `SET revision = CASE WHEN revision = ? THEN revision + 1 END` on a
    `NOT NULL` column. A stale revision yields `NULL`, the `NOT NULL` constraint fails, and
    the whole batch rolls back with a not-null violation on that column.
  - **Skip:** a following `INSERT … SELECT … WHERE changes() = 1` inserts nothing when the
    guard changed nothing. `changes()` sees the previous statement in the batch on D1 too.
- `.returning()` gives the changed rows on both: `[]` when stale, `[{ revision: 2 }]` when
  not. `run()` results differ: D1 returns `{ success, meta: { changes, … } }`, the proxy
  returns whatever its `run` callback returns.

### Constraint errors

All five kinds are distinguishable on both targets, for a single statement and inside a batch
(ran):

| Kind | D1 (workerd) message | `node:sqlite` `errcode` and message |
|---|---|---|
| unique | `D1_ERROR: UNIQUE constraint failed: p.slug: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)` | 2067, `UNIQUE constraint failed: p.slug` |
| primary key | `… UNIQUE constraint failed: p.id: … (extended: SQLITE_CONSTRAINT_PRIMARYKEY)` | 1555, `UNIQUE constraint failed: p.id` |
| foreign key | `… FOREIGN KEY constraint failed: … (extended: SQLITE_CONSTRAINT_FOREIGNKEY)` | 787, `FOREIGN KEY constraint failed` |
| check | `… CHECK constraint failed: qty >= 0: … (extended: SQLITE_CONSTRAINT_CHECK)` | 275, `CHECK constraint failed: qty >= 0` |
| not null | `… NOT NULL constraint failed: c.qty: … (extended: SQLITE_CONSTRAINT_NOTNULL)` | 1299, `NOT NULL constraint failed: c.qty` |

- D1 errors carry nothing structured: the kind and target are only in the message text. The
  D1 `Error` has the same text without `D1_ERROR: ` as its `cause`.
- `node:sqlite` errors have `code: "ERR_SQLITE_ERROR"`, the numeric extended `errcode` and
  `errstr: "constraint failed"`.
- Drizzle wraps a failing single statement in `DrizzleQueryError` with the driver's error as
  `cause`. A failing batch throws the driver's error unwrapped (ran, both drivers).

### Foreign keys in migrations

All ran on workerd with a `parent` table, `child` rows that reference it, and `grandchild`
rows that reference `child`:

- D1 enforces foreign keys and reports `PRAGMA foreign_keys` as `1`. `PRAGMA foreign_keys=OFF`
  is accepted without an error and changes nothing, in a batch and as separate statements.
- **Kit's rebuild of a table referenced with `ON DELETE CASCADE`** (`PRAGMA foreign_keys=OFF`,
  `__new_parent`, copy, `DROP TABLE parent`, rename) succeeds and leaves the child table
  empty. `DROP TABLE` runs an implicit `DELETE`, and the cascade runs. The same happens with
  `PRAGMA defer_foreign_keys=ON`, as Cloudflare documents (docs). The cascade is transitive:
  saving and restoring `child` around the rebuild still lost every `grandchild`.
- **The same rebuild of a table referenced without an action** (`NO ACTION`):
  - as Kit writes it, the batch fails with `FOREIGN KEY constraint failed`;
  - with `PRAGMA defer_foreign_keys=ON`, it fails at commit (local workerd reports this as
    "internal error" and breaks the input gate; the remote message is not verified);
  - with `PRAGMA defer_foreign_keys=ON` first and `PRAGMA defer_foreign_keys=OFF` last, it
    succeeds and every child row stays. Cloudflare documents that `OFF` discards outstanding
    violations rather than reporting them (docs), so this also commits real violations.
- Renaming the old table aside first does not help. The rename rewrites the children's
  `REFERENCES` to the old name (`legacy_alter_table=ON` did not change that), and dropping
  the old table then cascades and leaves the children referencing a dropped table.
- Rebuilding a table that no other table references (a leaf) is safe on D1.
- `PRAGMA foreign_key_check` works on D1 and returns `[]` on a clean database.

On `node:sqlite` (ran):

- Inside a transaction, `PRAGMA foreign_keys=OFF` is a no-op (SQLite's documented rule). A
  Kit rebuild of the cascading parent inside `BEGIN IMMEDIATE` with foreign keys on also left
  `child` empty, the same as D1.
- bikestack migrates today on a connection whose foreign keys are still off, and switches them
  on afterwards. Under that, the same rebuild kept every child row. bikestack's migrations
  `0003` (rebuilds `measurement`) and `0005` (rebuilds `work_entry`) are Kit rebuilds of
  tables other tables reference with `NO ACTION`. Going by the workerd results above, both
  would fail on D1 once those tables hold referencing rows (not run against bikestack's own
  migrations). The squash removes them.

### Limits

- 100 bound parameters per query: Kit's multi-row insert of 40 rows × 3 columns failed on
  workerd with `too many SQL variables` (ran). The same insert succeeded on `node:sqlite`, so
  only the D1 tests catch it.
- 100 KB per statement, also per statement inside a batch; 1,000 queries per invocation on
  Workers Paid (50 on Free), a batch counting as one (docs).
- Integers beyond 2^53: D1 returned `2^53 + 2` as a JavaScript number, while the proxy over
  `node:sqlite` threw `RangeError: Value is too large to be represented as a JavaScript
  number` (ran). Values that large belong in text columns.

### Not available in `cf` 1.0.0-rc.6

There is no `cf d1 export`, `import` or `execute --file` (ran: `cf d1 --help`). Moving data
between D1 and a standalone database needs the D1 HTTP API, Wrangler, or a dump written by the
app (open question 6).

## The contract

Unchanged from the issue, with the details the spikes add:

- Shared code holds an `AppDatabase`: async operations only, `batch` for atomic writes, and no
  `transaction` in the type.
- A write that depends on a read uses a guard in the batch (the `CASE` abort or the
  `changes()` skip above), or `.returning()` checked afterwards when nothing else in the batch
  depends on it.
- Constraint failures are recognised as one `ConstraintViolation` type on both targets.
- Integers stay within 2^53. Multi-row inserts are chunked to 100 bound parameters.
- The same behaviour suite runs on workerd and on Node.

## Module layout

The issue puts everything under `/sqlite`. A Worker bundle must not import `node:sqlite` or
`node:fs`, and the Node code must not import `cloudflare:*`, so the design splits it by
runtime. Each subpath lists what it may import.

| Export | Imports | Contents |
|---|---|---|
| `/sqlite` | Web APIs, `drizzle-orm` | `AppDatabase`, `ConstraintViolation` and `constraintViolationOf`, the revision guard, chunking, migration names and their order |
| `/sqlite/d1` | `drizzle-orm/d1` | `d1Database` |
| `/sqlite/node` | `node:sqlite`, `node:fs`, `drizzle-orm/sqlite-proxy` | `nodeDatabase`, `openDatabase`, `readMigrations`, `applyMigrations`, the pre-migration copy |
| `/sqlite/testing` | `vitest`, `drizzle-orm` | `describeDatabaseContract`, the behaviour suite |
| `/sqlite/testing/node` | `node:sqlite`, `node:fs` | `temporaryDatabase` |
| `/sqlite/vitest` | `@cloudflare/vitest-plugin` (Node side, config only) | `d1TestMigrations` for `vite.config.ts` |
| `bin: app-kit` | Node | `app-kit migrations check` |

`@cloudflare/vitest-plugin` and `vitest` become optional peer dependencies, like Hono, Drizzle
and Zod.

## Module API

Sketches, not final signatures. Names follow bikestack's where the thing already exists.

### `/sqlite`

```ts
export type AppDatabase<R extends AnyRelations = EmptyRelations> =
  Omit<SQLiteAsyncDatabase<"async", unknown, R>, "transaction"> & {
    batch<U extends BatchItem<"sqlite">, T extends Readonly<[U, ...U[]]>>(
      items: T,
    ): Promise<BatchResponse<T>>
  }

export type ConstraintKind = "unique" | "primary-key" | "foreign-key" | "check" | "not-null"

export class ConstraintViolation extends Error {
  readonly kind: ConstraintKind
  /** What SQLite named: `table.column`, several joined by ", ", or the CHECK expression. */
  readonly target: string
}

/**
 * The violation behind an error from either driver, wherever it sits in the cause chain
 * (Drizzle wraps single statements and not batches). Reads the D1 message's
 * `(extended: SQLITE_CONSTRAINT_…)` or `node:sqlite`'s `errcode`. Null for anything else.
 */
export function constraintViolationOf(problem: unknown): ConstraintViolation | null

/** `CASE WHEN col = expected THEN col + 1 END`, for a NOT NULL revision column. */
export function nextRevision(column: SQLiteColumn, expected: number): SQL
/** Whether a violation is the guard on `column` refusing a stale revision. */
export function isStaleRevision(violation: ConstraintViolation, column: SQLiteColumn): boolean

export const MAX_BOUND_PARAMETERS = 100
/** Rows in chunks whose insert stays within the bound-parameter limit. */
export function chunkRows<T extends object>(rows: readonly T[], columnsPerRow: number): T[][]

export const MIGRATIONS_TABLE = "d1_migrations"
export const MIGRATIONS_DIR = "migrations"
export const MIGRATIONS_PATTERN = "migrations/*/migration.sql"
/** The order `cf` applies migrations in. */
export function compareMigrationNames(a: string, b: string): number
```

Adapters do not translate errors. `constraintViolationOf` recognises the driver's error where
it is caught. This keeps the D1 adapter a plain Drizzle instance; bikestack's adapter
translates at the source instead (open question 3).

### `/sqlite/d1`

```ts
/** Drizzle's D1 driver, typed as the contract. */
export function d1Database<R extends AnyRelations>(
  binding: D1Database,
  config?: { relations?: R; logger?: Logger },
): AppDatabase<R>
```

### `/sqlite/node`

```ts
/** The contract over an open file: Drizzle's proxy driver, batches in BEGIN IMMEDIATE … COMMIT. */
export function nodeDatabase<R extends AnyRelations>(
  file: DatabaseSync,
  config?: { relations?: R },
): AppDatabase<R> & { close(): void }

export interface Migration {
  /** The name `cf` records: `20261201154432_init/migration.sql`. */
  readonly name: string
  readonly sql: string
}

/** Every `migrations/*\/migration.sql` under `dir`, in `cf`'s order. */
export function readMigrations(dir: string): Migration[]

/**
 * Applies what `d1_migrations` does not name, each migration in its own BEGIN IMMEDIATE
 * with its row, foreign keys on, as on D1. Pending is read again inside each transaction,
 * so two processes cannot apply the same one. A migration that leaves a broken foreign key
 * (`PRAGMA foreign_key_check`) is rolled back. Returns the names applied.
 */
export function applyMigrations(file: DatabaseSync, migrations: readonly Migration[]): string[]

/** bikestack's open lifecycle, on node:sqlite and d1_migrations. */
export function openDatabase(path: string, options: OpenOptions): OpenResult
```

`openDatabase` keeps bikestack's steps and refusals, adapted:

1. Inspect on a read-only connection. Refuse `absent`, `unreadable`, and `newer-schema`: a
   name in `d1_migrations` that the shipped migrations do not contain. `changed-migration`
   goes, since there is no hash (finding 4); the CI check replaces it.
2. If migrations are pending and the file holds data, `VACUUM INTO` a copy beside it and prune
   to the kept number.
3. `applyMigrations` with foreign keys **on**. This departs from bikestack, which migrates with
   them off. It makes a migration behave as it will on D1, so a rebuild that would delete rows
   on D1 also deletes them in the Node tests.
4. Pragmas: WAL, busy timeout 5 s, `synchronous=NORMAL`, foreign keys on. `legacy_alter_table`
   is set off explicitly; `node:sqlite` bundles its own SQLite, so the macOS system-library
   problem bikestack works around does not arise, but the setting costs nothing.

The standalone build reads the migrations from a `migrations/` folder copied into the image,
through `readMigrations`. Embedding them in the bundle instead is part of the build step in
#16 (open question 7).

### `/sqlite/testing`

```ts
export interface DatabaseUnderTest {
  /** A fresh database with the suite's tables and nothing else. */
  readonly db: AppDatabase
  /** Raw SQL, for setting up the suite's tables. */
  exec(statements: readonly string[]): Promise<void>
  dispose(): Promise<void>
}

/** The behaviour suite (bikestack's behaviour.ts, extended). */
export function describeDatabaseContract(
  name: string,
  create: () => Promise<DatabaseUnderTest>,
): void
```

The suite covers what the spikes probed, on the suite's own tables:

- queries and value encoding: text, integers up to 2^53 − 1, reals, bytes, booleans, null;
- the five constraint kinds, single and in a batch, through `constraintViolationOf`;
- batch rollback;
- the revision guard (abort) and the `changes()` skip;
- a multi-row insert over 100 parameters, chunked by `chunkRows`. Without chunking it must
  fail, but only on D1; the suite asserts the failure only where the adapter reports the limit.

bikestack's suite also has a test for two independent connections to one file. That stays in
the Node tests, since D1 has no second connection.

### `/sqlite/testing/node`

```ts
/** A fresh file in a temporary directory, opened through openDatabase. */
export function temporaryDatabase(migrations?: readonly Migration[]): TemporaryDatabase
```

### `/sqlite/vitest` and the workerd side

```ts
// vite.config.ts, in cloudflareTest's miniflare.bindings
TEST_MIGRATIONS: await d1TestMigrations(import.meta.dirname)
```

`d1TestMigrations(projectPath)` calls `readD1Migrations` in its object form with
`MIGRATIONS_DIR` and `MIGRATIONS_PATTERN`, and throws when it finds no migrations, so the
silent `[]` (finding 3) cannot recur. Tests apply them with the plugin's own
`applyD1Migrations(env.DB, env.TEST_MIGRATIONS)`, which writes the same table as `cf`.

For a migration test (a rebuild, a data change), the app applies the migrations up to the one
before, seeds rows in every table that references the changed one, applies the rest and counts
the rows. app-kit can offer `migrationsBefore(migrations, name)` to split the list.

## The migration standard

- **Layout:** `migrations/<timestamp>_<name>/migration.sql`, as Drizzle Kit 1.0 writes it,
  with Kit's `snapshot.json` beside it. A hand-written migration uses the same shape and a
  UTC `YYYYMMDDHHMMSS` prefix.
- **Workers:** in `worker.yml`, before deploy:
  `cf d1 migrations apply <database-id> --dir migrations --pattern 'migrations/*/migration.sql'`.
  The database ID comes from the app's configuration, not from app-kit.
- **Standalone:** `openDatabase` at startup, after the pre-migration copy.
- **Tests:** `applyD1Migrations` under workerd, `applyMigrations` through `temporaryDatabase`
  under Node.
- **Each app squashes** its existing migrations into one baseline before its first D1 deploy
  (decided). The baseline is a Kit migration generated from the current schema into an empty
  folder.

### Foreign keys in migrations

The rule follows from the spikes:

- A migration never sets `PRAGMA foreign_keys`. On D1 it does nothing, and Kit's generated
  rebuilds rely on it.
- Rebuilding a table that no other table references is fine.
- Rebuilding a table that other tables reference, without an `ON DELETE` action, uses
  `PRAGMA defer_foreign_keys = on` before and `PRAGMA defer_foreign_keys = off` after, and has
  a test that seeds the referencing rows and checks they survive. The test also runs
  `PRAGMA foreign_key_check`, since `off` hides real violations.
- Rebuilding a table that other tables reference with `ON DELETE CASCADE` is not done by
  drop and rename. Either the change avoids a rebuild (a new column, a new table, a trigger),
  or the migration rebuilds the whole referencing subtree: create every `__new_` table, copy
  parents before children, drop children before parents, rename. That needs a test as above.

### The migration check

`app-kit migrations check [--base <ref>]`, run by `verify` and in CI. It refuses:

1. a layout `cf` would not apply: a file directly in `migrations/`, a folder without
   `migration.sql`, or a folder name without a numeric prefix;
2. `PRAGMA foreign_keys` in any form, outside comments and strings;
3. `BEGIN`, `COMMIT`, `ROLLBACK` and `SAVEPOINT`, which D1 refuses;
4. a `DROP TABLE` of a table that another table still references at that point, unless that
   table is also dropped in the same migration. The check finds this by replaying the
   migrations into an empty in-memory `node:sqlite` database and reading
   `PRAGMA foreign_key_list` before each one;
5. against `--base` (the pull request's base branch): a change to or removal of a migration
   that exists on the base, and a new migration that sorts before the newest one on the base.
   This replaces the hash comparison bikestack and homeflow make at open time;
6. a statement over 100 KB.

Rule 5 needs git history in CI (`fetch-depth: 0`, or a fetch of the base). With no `--base`,
rules 1 to 4 and 6 still run.

## What each app must change

### bikestack

- Drizzle 0.45 → 1.0 rc, Kit 0.31 → 1.0 rc. The proxy driver's new executor shape changes
  `src/db/sqlite/adapter.ts`, which is replaced by `nodeDatabase`.
- `src/db/database.ts` keeps its `Database` shape over app-kit's `AppDatabase`.
- `src/db/errors.ts` becomes the import of `ConstraintViolation` and `constraintViolationOf`.
- `src/db/sqlite/{open,migrations,testing}.ts` are replaced by `openDatabase`,
  `applyMigrations` and `temporaryDatabase`. `__drizzle_migrations`, `migrations/index.ts`, the
  embed script and `meta/_journal.json` go.
- The squash: one baseline migration in the folder layout. `0003` and `0005`, the rebuilds that
  would fail on D1 with referencing rows present, disappear into it, and
  `draft-migration.test.ts` goes with them.
- `behaviour.ts` is replaced by `describeDatabaseContract`, run on workerd and on Node.
- An existing `app.sqlite` has `__drizzle_migrations`, not `d1_migrations`: the data import
  (open question 6) starts from a fresh baseline database.
- Bun goes with #16, so `bun:sqlite` gives way to `node:sqlite`.
- Its 4 files that batch and 7 uses of `constraintViolationOf` keep working unchanged.

### homeflow

- Drizzle 1.0 rc and the bun-sqlite driver → `nodeDatabase` and `d1Database`.
- The transaction boundary (`sqliteTransactionBoundary`, D17) goes. Its one real use is the
  scenario save: read the household revision, add one, delete and reinsert every row. That
  becomes one batch whose first statement is the `nextRevision` guard on `household.revision`,
  followed by the deletes and chunked inserts. A stale save fails as a not-null violation that
  `isStaleRevision` recognises, and nothing is written. homeflow's D17 needs a superseding
  decision in homeflow.
- `databaseOf` and the `UnitOfWork` port go with it (5 uses outside tests).
- `openHouseholdDatabase` keeps its refusals through `openDatabase`. Homeflow's journal mode
  is DELETE, not WAL, so `openDatabase` takes the journal mode as an option (open question 8).
- Its migrations are squashed the same way. They have no `ON DELETE CASCADE` and no
  `PRAGMA foreign_keys`.

### wowget

- Its service applies flat `migrations/*.sql` with `cf` and the string form of
  `readD1Migrations`, which works for its layout. It adopts the standard only if it moves to
  Drizzle; until then, the check's layout rule would refuse it, so the check takes the layout
  as an option or wowget does not run it (open question 9).

## Open questions for the owner

1. **The subpath split.** The issue says "`/sqlite` exports both adapters". The design splits
   by runtime (`/sqlite`, `/sqlite/d1`, `/sqlite/node`, the testing subpaths) so a Worker
   bundle never imports `node:sqlite`. Accept the split?
2. **Remote D1 checks.** Everything above ran on local workerd. Before the first app deploys,
   one throwaway D1 database in the owner's account would confirm: the error messages and
   their `(extended: …)` part; the cascade on a Kit rebuild; the deferred-FK commit error;
   whether `cf`'s remote apply of one migration is atomic; and the 100-parameter limit. May an
   agent create and delete one, or does the owner run a provided script?
3. **Where errors are translated.** The design recognises driver errors with
   `constraintViolationOf` where they are caught. bikestack throws `ConstraintViolation` from
   the adapter instead. Recognition keeps the D1 adapter plain Drizzle; translation means a
   caller can `instanceof` the error directly. Which?
4. **Edited migrations.** With no hash in `d1_migrations`, the open-time `changed-migration`
   refusal goes and the CI check (rule 5) replaces it. Alternatively the Node applier could
   keep hashes in a second table that `cf` never writes, which would then be missing on D1.
   The design prefers CI only.
5. **Foreign keys on during Node migrations.** The design migrates with them on, for parity
   with D1. bikestack's existing rebuild test would then fail, as the migration would on D1;
   the squash removes both.
6. **Moving data.** `cf` rc.6 has no export or import. The adoption notes need one path for
   the first import (from `app.sqlite` into D1) and for moves later (D1 ↔ standalone): the D1
   HTTP API's import and export, Wrangler, or an app-level dump. Which does the owner prefer?
   Does a moved database keep its `d1_migrations` rows (the export would need to include the
   table)?
7. **Migrations in the standalone image.** Read from a copied folder at startup, or embedded
   by the build step from #16?
8. **Journal mode.** bikestack uses WAL, homeflow DELETE (its files may sit in a synced
   folder). An option on `openDatabase`, defaulting to WAL?
9. **wowget's flat layout.** Leave wowget out of the standard until it uses Drizzle, or make
   the layout configurable?
10. **The same-second prefix.** Kit can give two migrations the same timestamp. The check
    could refuse equal prefixes; the cost is regenerating one migration when it happens.
11. **A post-apply check on D1.** `worker.yml` could run `PRAGMA foreign_key_check` through
    `cf d1 query` after applying and fail the job on any row. The data is already committed by
    then, but the failure is visible before the deploy.

## Spikes

Throwaway, outside the repository. They are kept with the session notes, not committed:
a `cloudflare.config.ts` with one local D1 binding; Vitest suites in the Cloudflare pool for
the bookkeeping table, foreign keys and the Drizzle probe; the same probe on `node:sqlite`
through the proxy adapter and the `node-sqlite` driver; a prototype applier; and a type check
of `AppDatabase` against both drivers. The cases they ran are described above in enough detail
to redo them.

## Progress log

Active: none.

- 2026-12-01: design written from the spikes above. Next: the owner reads it and answers the
  open questions; implementation starts after #16 is merged.
