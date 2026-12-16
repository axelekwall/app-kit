# The database contract and the migration standard

The design for issue #17: one database contract for D1 on Workers and `node:sqlite` in the
standalone image, and one standard for migrations. It belongs to the v0.2 Workers direction
(#16). This document is the design phase only. Implementation starts after #16 (pnpm, Vite+,
the build step, `worker.yml`) is merged and the owner has read this.

The facts below were checked on 2026-12-01 against `cf` 1.0.0-rc.6, Drizzle ORM and Drizzle
Kit 1.0.0-rc.6, `@cloudflare/vitest-plugin` 1.10.0 (workerd 1.20261127.1, Miniflare
5.20261127.0-beta), Node 26.13.1 (`node:sqlite`, SQLite 3.54.1) and Vitest 5.1.2. Each fact
is labelled with how it was established:

- **ran:** reproduced by a spike script. "workerd" means local workerd through Miniflare, not
  the D1 service.
- **cli:** observed by running `cf` or `drizzle-kit` by hand in the spike project. No script
  was kept.
- **source:** read in the installed package's code.
- **docs:** Cloudflare's documentation only.
- **remote:** ran against a throwaway D1 database in the owner's account on 2026-12-02,
  through the D1 HTTP API (`cf d1 query --batch` and `cf d1 migrations apply`). The database
  was deleted afterwards. See "The remote D1 check" for what this covers and what it does not.

## What differs from the issue

Six findings change the issue's text. The design below follows the findings.

1. **Drizzle Kit 1.0 names folders by timestamp, not by number** (cli). `drizzle-kit generate`
   writes `migrations/20261201154432_init/migration.sql` with a `snapshot.json` beside it. 1.0
   rc has no option to choose another prefix (source: its config type has no
   `migrations.prefix`). The prefix has one-second resolution: two migrations generated in the
   same second got the same prefix. Their order then falls to the name, which can invert the
   order they were generated in (`…_add_x` sorts before `…_init`).
2. **`--pattern` needs `--dir`** (cli, source). `cf d1 migrations apply <id> --pattern
   'migrations/*/migration.sql'` fails with "You have set --pattern … but have not set --dir".
   The working command is `cf d1 migrations apply <database-id> --dir migrations --pattern
   'migrations/*/migration.sql'`. `cf` reads neither setting from `cloudflare.config.ts`
   (source: the apply handler reads only the flags). Without `--pattern`, `cf` applies nothing
   and prints a hint (cli). `<database-id>` must be a UUID v4 or 32 hex characters, not a name
   (source). In a non-interactive shell `cf` answers its own confirmation prompt with yes (cli).
3. **`readD1Migrations(path)` silently returns `[]` for the folder layout** (ran). The string
   form hard-codes `*.sql`. The object form works: `readD1Migrations({ projectPath,
   migrationsDir: "migrations", migrationsPattern: "migrations/*/migration.sql" })`.
4. **The bookkeeping table holds names only** (source, ran). It records no hash, so neither
   target can see that an applied migration was edited afterwards. The first and second
   apps refuse such a database today. That check moves to CI (see "The migration check").
5. **A Kit table rebuild of a referenced table never works on D1** (ran, workerd). With
   `ON DELETE CASCADE` it silently empties the referencing tables; without an action it fails.
   `PRAGMA defer_foreign_keys` alone fixes neither. Two recipes that do work are below.
6. **Drizzle 1.0's `node-sqlite` driver has no `batch`** (source, ran). The Node adapter must be
   the proxy driver, and it only decodes values like D1 when given Drizzle's codecs (ran).

## Verified facts

### The bookkeeping table

`cf` 1.0.0-rc.6 and `applyD1Migrations` in `@cloudflare/vitest-plugin` 1.10.0 create the
same table (source; ran for the plugin, cli for `cf --local`):

```sql
CREATE TABLE IF NOT EXISTS "d1_migrations"(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);
```

- `name` is the file's path relative to `--dir`, with `/` separators:
  `20261201154432_init/migration.sql` (ran, cli). Cloudflare documents the same rule (docs).
- `applied_at` is SQLite's `CURRENT_TIMESTAMP`: UTC text, `2026-12-01 15:45:07` (ran).
- Pending is the set difference between the files found and the names in the table, by name
  only (source). A file whose name sorts before an applied one is still applied.
- Files are sorted per path segment: by the integer before the first `_`, then by string
  (source, `cf` and the plugin).
- Each migration is applied together with its `INSERT INTO d1_migrations (name)`:
  - `applyD1Migrations` sends the file's statements and the insert as one `db.batch` (source).
  - `cf --local` sends the file and the insert as one batch (source). A migration whose second
    statement failed left neither its table nor its row (cli).
  - `cf` without `--local` sends the file and the insert as one `query` call to the D1 HTTP
    API (source). That call is atomic (remote): with one good migration and one whose third
    statement failed, the good one was applied and recorded, the failing one left neither its
    table nor its row, and `cf` stopped there.
- The plugin's splitter keeps `--> statement-breakpoint` as a leading SQL comment on the next
  statement, which is harmless, and keeps a trigger body with `;` inside it as one statement
  (ran). `cf`'s splitter was not tested on triggers.
- A prototype Node applier, run on a copy of the database that `cf --local` had migrated,
  found both migrations applied and changed nothing (ran). A fresh database migrated by it
  got byte-identical names.

### Drizzle 1.0 drivers

- **D1** (`drizzle-orm/d1`): `DrizzleD1Database` extends `SQLiteAsyncDatabase<'async', …>`
  and has `batch` (source). `db.transaction()` fails on D1 at `begin`: "To execute a
  transaction, please use the state.storage.transaction() … APIs instead of the SQL BEGIN
  TRANSACTION" (ran, workerd).
- **`node:sqlite`** (`drizzle-orm/node-sqlite`): it has no `batch` (source; ran:
  `db.batch is not a function`). It runs in Drizzle's `'sync'` mode, and `db.run(sql)`
  executes when called, before it is awaited or handed to a batch (ran: an un-awaited
  `db.run` inserted its row). It cannot carry the batch contract.
- **Proxy** (`drizzle-orm/sqlite-proxy`): 1.0 changed its shape to an executors object,
  `{ get, all, run, batch }`, with a `rowMode` per call (source). Drizzle asked for `array`
  rows in every spike query (ran). Queries stay lazy until awaited or batched (ran). A batch
  callback over `node:sqlite` that wraps the items in `BEGIN IMMEDIATE … COMMIT` passed the
  same probe as D1 (ran).
- **Codecs.** Drizzle 1.0 decodes column values through per-driver codecs. The proxy without
  codecs returned a boolean column as `1` and a blob as `Uint8Array`, where D1 returns `true`
  and `Buffer` (ran). With `codecs: nodeSQLiteCodecs` (from `drizzle-orm/node-sqlite/codecs`)
  and `setReadBigInts(true)` on the statements, it returned `true`, `Buffer`, and a number for
  an integer above 2^53, as D1 does (ran). `d1Codecs` gave the same result.
- **One type for both** (ran): the type below accepts a `drizzle-orm/d1` and a
  `drizzle-orm/sqlite-proxy` instance, with and without relations, types relational queries and
  mixed batches, and rejects the synchronous `drizzle-orm/node-sqlite` instance; `db.transaction`
  is a type error on it. `src/sqlite/database.test.ts` holds this.

  ```ts
  type AppDatabase<R extends AnyRelations = EmptyRelations> =
    Omit<SQLiteAsyncDatabase<"async", unknown, R>, "transaction"> & { batch: Batch }
  ```

### Batches and conditional writes

The same probe ran against D1 in workerd and against the proxy adapter over `node:sqlite`,
with identical outcomes (ran):

- A failing first or second statement rolls back the whole batch. Cloudflare documents this
  for any statement (docs).
- A guarded `UPDATE … WHERE id = ? AND revision = ?` that matches no row is not an error. The
  rest of the batch commits. A stale guard therefore does not stop a batch by itself.
- Two ways to make the rest of a batch depend on the guard:
  - **Abort:** `SET revision = CASE WHEN revision = ? THEN revision + 1 END` on a
    `NOT NULL` column. A stale revision yields `NULL`, the `NOT NULL` constraint fails, and
    the whole batch rolls back with a not-null violation on that column. When the row does
    not exist, the `UPDATE` changes nothing and the batch commits.
  - **Skip:** a following `INSERT … SELECT … WHERE changes() = 1` inserts its row when the
    guard changed one row, and nothing when it changed none. Both cases ran on both targets.
- `.returning()` gives the changed rows on both: `[]` when stale, `[{ revision: 2 }]` when
  not. `run()` results differ: D1 returns `{ success, meta: { changes, … } }`, the proxy
  returns whatever its `run` callback returns.

### Constraint errors

All five kinds are distinguishable on both targets, as a single statement and as the second
statement of a batch; primary key was also tested as the first (ran):

| Kind | D1 (workerd) message | `node:sqlite` `errcode` and message |
|---|---|---|
| unique | `D1_ERROR: UNIQUE constraint failed: p.slug: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)` | 2067, `UNIQUE constraint failed: p.slug` |
| primary key | `… UNIQUE constraint failed: p.id: … (extended: SQLITE_CONSTRAINT_PRIMARYKEY)` | 1555, `UNIQUE constraint failed: p.id` |
| foreign key | `… FOREIGN KEY constraint failed: … (extended: SQLITE_CONSTRAINT_FOREIGNKEY)` | 787, `FOREIGN KEY constraint failed` |
| check | `… CHECK constraint failed: qty >= 0: … (extended: SQLITE_CONSTRAINT_CHECK)` | 275, `CHECK constraint failed: qty >= 0` |
| not null | `… NOT NULL constraint failed: c.qty: … (extended: SQLITE_CONSTRAINT_NOTNULL)` | 1299, `NOT NULL constraint failed: c.qty` |

- D1 errors carry nothing structured: the kind and target are only in the message text. The
  D1 `Error` has the same text without `D1_ERROR: ` as its `cause`.
- Remote D1 gave the same text for all five kinds, single and as the second statement of a
  batch, with the batch rolled back each time (remote). Through the HTTP API the message has
  `[7500]` in front instead of `D1_ERROR: `, so the recognition must find the
  `… constraint failed…(extended: SQLITE_CONSTRAINT_…)` part anywhere in the message rather
  than at its start.
- `node:sqlite` errors have `code: "ERR_SQLITE_ERROR"`, the numeric extended `errcode` and
  `errstr: "constraint failed"`.
- Drizzle wraps a failing single statement in `DrizzleQueryError` with the driver's error as
  `cause`. A failing batch throws the driver's error unwrapped (ran, both).
- Unique indexes on expressions name the index rather than columns: remote D1 reported
  `UNIQUE constraint failed: index 'c_qty_expr_unique': SQLITE_CONSTRAINT (extended:
  SQLITE_CONSTRAINT_UNIQUE)` (remote).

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
  - with `PRAGMA defer_foreign_keys=ON`, it fails at commit. Local workerd reports this as
    "internal error" and breaks the input gate. Remote D1 reports `D1 DB was reset and rolled
    back to its last known good state because the application left the database in a state
    where constraints were violated: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT
    (extended: SQLITE_CONSTRAINT_FOREIGNKEY)`, and the data is unchanged (remote). A deferred
    violation left by an ordinary write gives the same message (remote);
  - with `PRAGMA defer_foreign_keys=ON` first and `PRAGMA defer_foreign_keys=OFF` last, it
    succeeds and every child row stays. Cloudflare documents that `OFF` discards outstanding
    violations rather than reporting them (docs), so this also commits real violations.
- **A subtree rebuild works with cascades** (the recipe under "Foreign keys in migrations"
  below). Every row in all three tables stayed, `PRAGMA foreign_key_check` was empty, the
  renamed tables referenced each other by their final names, and a later `DELETE` of a parent
  still cascaded through both levels.
- Renaming the old table aside first does not help. The rename rewrites the children's
  `REFERENCES` to the old name (`legacy_alter_table=ON` did not change that), and dropping
  the old table then cascades and leaves the children referencing a dropped table.
- Rebuilding a table that no other table references (a leaf) is safe on D1.
- A migration that creates a trigger with two statements in its body applied through
  `applyD1Migrations`, and the trigger fired.

On `node:sqlite` (ran):

- Inside a transaction, `PRAGMA foreign_keys=OFF` is a no-op (SQLite's documented rule). Kit's
  rebuild of the cascading parent inside `BEGIN IMMEDIATE` with foreign keys on left `child`
  empty, as on D1.
- On a connection whose foreign keys are still off, the same rebuild kept every child row.
  The first app migrates this way today, so its tests cannot see what D1 would do.
- The `NO ACTION` rebuild failed with `defer_foreign_keys` on alone and succeeded with on and
  then off, as on D1. The subtree rebuild kept every row, as on D1.

### Limits

- 100 bound parameters per query: a Drizzle multi-row insert of 40 rows × 3 columns failed on
  workerd with `too many SQL variables` (ran). On remote D1, 99 parameters succeeded and 102
  failed with `too many SQL variables at offset 409: SQLITE_ERROR` (remote). The same insert succeeded on `node:sqlite`, so
  only the D1 tests catch it.
- 100 KB per statement, also per statement inside a batch; 1,000 queries per invocation on
  Workers Paid (50 on Free), a batch counting as one (docs).
- Integers beyond 2^53 come back as lossy JavaScript numbers on D1 (ran). Values that large
  belong in text columns.

### Not available in `cf` 1.0.0-rc.6

There is no `cf d1 export`, `import` or `execute --file` (cli: `cf d1 --help`). Moving data
between D1 and a standalone database needs the D1 HTTP API, Wrangler, or a dump written by the
app. The owner chose the D1 HTTP API, through a small app-kit script (D21).

## The contract

The issue's contract, with the details the spikes add:

- Shared code holds an `AppDatabase`: async operations only, `batch` for atomic writes, and no
  `transaction` in the type.
- A write that depends on a read uses a guard in the batch (the `CASE` abort or the
  `changes()` skip), or `.returning()` checked afterwards when nothing else in the batch
  depends on it. A guard needs its row to exist: a batch that may create it starts with
  `INSERT … ON CONFLICT DO NOTHING`.
- Constraint failures are recognised as one `ConstraintViolation` type on both targets.
- Integers stay within 2^53. Multi-row inserts are chunked to 100 bound parameters.
- The same behaviour suite runs on workerd and on Node.

## Module layout

A Worker bundle must not import `node:sqlite` or `node:fs`, and Node code must not import
`cloudflare:*`, so the design splits by runtime. Each subpath lists what it may import.

| Export | Imports | Contents |
|---|---|---|
| `/sqlite` | Web APIs, `drizzle-orm` | `AppDatabase`, `ConstraintViolation` and `constraintViolationOf`, the revision guard, `changedRows`, chunking, migration names and their order, the migration rules as functions |
| `/sqlite/d1` | `drizzle-orm/d1` | `d1Database` |
| `/sqlite/node` | `node:sqlite`, `node:fs`, `drizzle-orm/sqlite-proxy` | `nodeDatabase`, `openDatabase`, `readMigrations`, `applyMigrations`, `adoptBaseline`, the pre-migration copy |
| `/sqlite/testing` | `vite-plus/test`, `drizzle-orm` | `describeDatabaseContract`, the behaviour suite (D24) |
| `/testing` | `node:sqlite`, `node:fs` | `temporaryDatabase`, where the plan already puts it |
| `/sqlite/vitest` | `@cloudflare/vitest-plugin` (config side) | `d1TestMigrations` for `vite.config.ts` |
| `bin: app-kit` | Node | `app-kit check-migrations` |

`@cloudflare/vitest-plugin` becomes an optional peer dependency, like Hono, Drizzle and Zod, with
`/sqlite/vitest`. The suite needs no `vitest` peer: it imports `vite-plus/test` (D24).

This departs from the issue and the plan in four places, which the owner accepted (D19):

- the issue has `/sqlite` export both adapters; the design splits by runtime;
- the issue has `/sqlite` export the migration check; it runs from the bin, with its rules as
  functions in `/sqlite`;
- the plan gives `/sqlite` only the open-and-migrate lifecycle; it also holds the contract
  types, error recognition and the guard helpers;
- the plan leaves the second app's transaction boundary to that app; the batch-only contract removes
  it, and this design describes the replacement.

## Module API

Sketches, not final signatures. Names follow the first app's where the thing already exists.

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
  /** What SQLite named, without D1's suffix: `table.column`, several joined by ", ",
   *  `index 'name'`, or the CHECK expression. The same string on both targets. */
  readonly target: string
}

/**
 * The violation behind an error from either driver, wherever it sits in the cause chain
 * (Drizzle wraps single statements and not batches). Reads the
 * `(extended: SQLITE_CONSTRAINT_…)` part wherever it sits in a D1 message (after `D1_ERROR: `,
 * `[7500] ` or D1's reset notice for a deferred violation), or `node:sqlite`'s `errcode`.
 * Null for anything else.
 */
export function constraintViolationOf(problem: unknown): ConstraintViolation | null

/** `CASE WHEN col = expected THEN col + 1 END`, for a NOT NULL revision column. */
export function nextRevision(column: SQLiteColumn, expected: number): SQL
/**
 * Whether a violation is a not-null failure on `column`. Only means "stale" when that
 * column's sole writer in the batch is `nextRevision`.
 */
export function isStaleRevision(violation: ConstraintViolation, column: SQLiteColumn): boolean

/** The row count a `run()` result reports, from either adapter. */
export function changedRows(result: unknown): number

export const MAX_BOUND_PARAMETERS = 100
/** Rows in chunks whose insert stays within the bound-parameter limit (D22). */
export function chunkRows<T>(rows: readonly T[], parametersPerRow: number, reserved?: number): T[][]

export const MIGRATIONS_TABLE = "d1_migrations"
/** The order `cf` applies migrations in. */
export function compareMigrationNames(a: string, b: string): number
```

The migrations folder defaults to `migrations` and is a parameter wherever it is read, since
an app may keep it elsewhere.

Adapters do not translate errors. `constraintViolationOf` recognises the driver's error where
it is caught. This keeps the D1 adapter a plain Drizzle instance. The first app's adapter
translates at the source today, so the first app changes its catch sites (D19).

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
/**
 * The contract over an open file: Drizzle's proxy driver with the node-sqlite codecs,
 * integers read as bigints and returned as numbers, as D1 returns them, and batches in
 * BEGIN IMMEDIATE … COMMIT.
 */
export function nodeDatabase<R extends AnyRelations>(
  file: DatabaseSync,
  config?: { relations?: R; logger?: Logger },
): AppDatabase<R> & { close(): void }

export interface Migration {
  /** The name `cf` records: `20261201154432_init/migration.sql`. */
  readonly name: string
  readonly sql: string
}

/** Every `<dir>/*\/migration.sql`, in `cf`'s order. */
export function readMigrations(dir: string): Migration[]

/**
 * Applies what `d1_migrations` does not name, each migration in its own BEGIN IMMEDIATE
 * with its row, foreign keys on, as on D1. Pending is read again inside each transaction,
 * so two processes cannot apply the same one. A migration is rolled back when
 * `PRAGMA foreign_key_check` reports a violation that was not there before it.
 * Returns the names applied.
 */
export function applyMigrations(file: DatabaseSync, migrations: readonly Migration[]): string[]

/** The first app's open lifecycle, on node:sqlite and d1_migrations. */
export function openDatabase(path: string, options: OpenOptions): OpenResult
```

`applyMigrations` compares `foreign_key_check` before and after each migration, counted per
foreign key, so a violation already in a file does not block later migrations, even through a
rebuild that renumbers its rows. D1 has no such check inside the
apply; `worker.yml` runs `PRAGMA foreign_key_check` after applying instead (D20).

`openDatabase` keeps the first app's steps and refusals, adapted:

1. Inspect on a read-only connection. Refuse `absent`, `unreadable`, and `newer-schema`: a
   name in `d1_migrations` that the shipped migrations do not contain. `changed-migration`
   goes, since there is no hash (finding 4); the CI check replaces it. A file without
   `d1_migrations` that holds tables goes to `adoptBaseline` (below) or is refused.
2. If migrations are pending and the file holds data, `VACUUM INTO` a copy beside it and prune
   to the kept number.
3. Set the busy timeout, the journal mode (WAL by default, an option for the second app's rollback
   journal) and `legacy_alter_table = OFF`, as the first app does before migrating.
4. `applyMigrations` with foreign keys **on**. This departs from the first app, which migrates with
   them off. It makes a migration behave as it will on D1.
5. `synchronous = NORMAL`, foreign keys on, and `nodeDatabase`.

The build step bundles the migrations into the standalone build (D20): at build time
`readMigrations` reads the folder, and the bundle carries the `Migration[]` that
`openDatabase` takes as its `migrations` option. The image holds no `migrations/` folder.

### `/sqlite/testing`

```ts
export interface DatabaseUnderTest {
  /** A fresh database with no tables. */
  readonly db: AppDatabase
  /** Raw SQL, for creating the suite's tables. */
  exec(statements: readonly string[]): Promise<void>
  /** Whether the target enforces D1's 100-parameter limit. */
  readonly limitsBoundParameters: boolean
  dispose(): Promise<void>
}

/** The behaviour suite (the first app's behaviour.ts, extended). */
export function describeDatabaseContract(
  name: string,
  create: () => Promise<DatabaseUnderTest>,
): void
```

The suite covers, on its own tables:

- queries and value encoding: text, integers up to 2^53 − 1, reals, bytes, booleans, null;
- the five constraint kinds, single and in a batch, through `constraintViolationOf`, with the
  same `target` string on both targets;
- batch rollback, the first and a later statement failing;
- the revision guard (stale, fresh, missing row) and the `changes()` skip (both cases);
- `changedRows` on both adapters;
- a multi-row insert over 100 parameters: it fails where `limitsBoundParameters` is true, and
  succeeds everywhere when chunked by `chunkRows`.

The first app's test of two independent connections to one file stays in the Node tests, since D1
has no second connection.

### `/testing`

```ts
/** A fresh file in a temporary directory, opened through openDatabase. */
export function temporaryDatabase(migrations?: readonly Migration[]): TemporaryDatabase
```

### `/sqlite/vitest` and the workerd side

```ts
// vite.config.ts, in cloudflareTest's miniflare.bindings
TEST_MIGRATIONS: await d1TestMigrations(import.meta.dirname)
```

`d1TestMigrations(projectPath, dir = "migrations")` calls `readD1Migrations` in its object
form and throws when it finds no migrations, so the silent `[]` (finding 3) cannot recur.
Tests apply them with the plugin's own `applyD1Migrations(env.DB, env.TEST_MIGRATIONS)`, which
writes the same table as `cf`.

For a migration test (a rebuild, a data change), the app applies the migrations up to the one
before, seeds rows in every table that references the changed one, applies the rest and counts
the rows. app-kit offers `migrationsBefore(migrations, name)` to split the list.

### app-kit's own tests

app-kit runs the suite twice in `verify`:

- **workerd:** a Vitest project in the Cloudflare pool whose Miniflare options declare one
  local D1 binding, with no Worker code and no `cloudflare.config.ts` (D24), and a
  `DatabaseUnderTest` built on `d1Database(env.DB)` that drops the suite's tables between tests.
- **Node:** a Vitest project in the default pool, with `nodeDatabase` over a `:memory:` file.

The applier, `openDatabase`, `adoptBaseline` and the migration check have Node tests over
temporary directories. One workerd test applies a fixture folder with `applyD1Migrations` and
reads the result with `applyMigrations`'s logic, to hold the two bookkeeping paths equal. How
the two Vitest projects sit in `verify` depends on the Vite+ setup from #16.

## The migration standard

- **Layout:** `migrations/<timestamp>_<name>/migration.sql`, as Drizzle Kit 1.0 writes it,
  with Kit's `snapshot.json` beside it. A hand-written migration uses the same shape and a
  UTC `YYYYMMDDHHMMSS` prefix.
- **Workers:** in `worker.yml`, before deploy:
  `cf d1 migrations apply <database-id> --dir migrations --pattern 'migrations/*/migration.sql'`,
  then `PRAGMA foreign_key_check` through `cf d1 query`. Any row fails the job before the
  deploy (D20). The data is already committed by then, so the failure is a signal to fix
  forward, not a rollback. The database ID comes from the app's configuration, not from
  app-kit.
- **Standalone:** `openDatabase` at startup, after the pre-migration copy.
- **Tests:** `applyD1Migrations` under workerd, `applyMigrations` through `temporaryDatabase`
  under Node.
- **Each app squashes** its existing migrations into one baseline before its first D1 deploy
  (decided). The baseline is a Kit migration generated from the current schema into an empty
  folder.

### Foreign keys in migrations

- A migration never sets `PRAGMA foreign_keys`. On D1 it does nothing, and Kit's generated
  rebuilds rely on it.
- Rebuilding a table that no other table references is fine as Kit writes it, without the
  pragma lines.
- **A table referenced without an `ON DELETE` action** is rebuilt between
  `PRAGMA defer_foreign_keys = on` and `PRAGMA defer_foreign_keys = off`. Since `off` discards
  violations, the migration's test runs `PRAGMA foreign_key_check` on seeded data.
- **A table referenced with `ON DELETE CASCADE`** is rebuilt with every table below it, as a
  subtree:
  1. create a `__new_` table for each, whose `REFERENCES` name the other `__new_` tables;
  2. copy the rows, parents before children;
  3. drop the old tables, children before parents;
  4. rename the `__new_` tables, parents before children. The renames rewrite the references
     to the final names.

  The spikes wrapped this in `defer_foreign_keys` on and off; whether it needs that was not
  tested.
- Either rebuild needs a test that seeds rows in every referencing table and counts them
  after, on workerd.

### The migration check

`app-kit check-migrations [--dir migrations] [--base <ref>] [--squash]`, run by `verify` and
in CI. The existing CLI accepts only `sync` and `check` with no arguments, so this needs its
argument handling extended. The name keeps it apart from `app-kit check`, the drift check.
It refuses:

1. a layout `cf` would not apply: a file directly in the folder, a folder without
   `migration.sql`, or a folder name without a 14-digit prefix;
2. two migrations with the same prefix (finding 1);
3. `PRAGMA foreign_keys` in any form, outside comments and strings;
4. `BEGIN`, `COMMIT`, `END`, `ROLLBACK` and `SAVEPOINT` as statements of their own, which D1
   refuses. A trigger's `BEGIN … END` is part of its `CREATE TRIGGER` statement and allowed;
5. a migration that would delete rows through a cascade or leave a broken reference. The
   check replays every migration statement by statement into an empty in-memory
   `node:sqlite` database with foreign keys on and some rows in every table, then compares
   row counts and `PRAGMA foreign_key_check` before and after each migration. This tests the
   recipes above rather than pattern-matching them;
6. against `--base` (the pull request's base branch): a change to or removal of a migration
   that exists on the base, and a new migration that sorts before the newest one on the base.
   This replaces the hash comparison the first and second apps make at open time. `--squash`
   allows exactly one replacement: every base migration removed and one baseline added, for
   the squash pull request. The base's migrations include Drizzle Kit 0.x's flat `*.sql`
   files, and, when the folder holds none on the base, those of a folder that has since left
   the app (D32);
7. a statement over 100 KB.

Rule 5 needs rows to exist. The check inserts one generated row per table, in dependency
order, from the table's columns and types. A table whose `CHECK` constraints refuse the
generated values is reported as untestable, not silently skipped. An app can supply its own
row for such a table, as SQL in a file the check reads, to make it testable (D20). Rule 6 needs git
history in CI: `worker.yml` checks out two commits deep and passes the merge commit's first
parent as the base (D28). Without `--base`, the other rules still run.

## Adopting an existing database

Existing files hold Drizzle's `__drizzle_migrations` journal and no `d1_migrations`. After the
squash, the baseline would count as pending, and its `CREATE TABLE`s would fail on the existing
schema. The adoption path:

- **Standalone (`adoptBaseline`).** When a file has no `d1_migrations` and has tables,
  `openDatabase` builds the baseline in a `:memory:` database and compares the two schemas as
  SQLite reports them, ignoring column order and the spelling of the SQL (D25). If
  they match, it creates `d1_migrations` with the baseline's row and drops
  `__drizzle_migrations`, inside one transaction, after the pre-migration copy. If they do not
  match, it refuses with a refusal that names the first difference. This only works once the
  file has applied every pre-squash migration, so an app ships its last pre-squash release
  first, and the squash release requires it.
- **D1 (first deploy).** The database is new: `cf` applies the baseline, then the data is
  imported as data only (`INSERT`s, no schema, no journal), with `PRAGMA defer_foreign_keys =
  on` so table order does not matter. A small app-kit script moves the data through the D1
  HTTP API's export and import, with no Wrangler (D21): it exports a standalone file's rows as
  a data-only SQL dump and imports it into D1, and runs the reverse for a move from D1 to a
  standalone file. The script reads the API token from the environment; app-kit stores none.

The adoption notes for each app, written with the implementation:

1. Release the last version on the old migrations, and run it against every database.
2. Squash: delete the old migrations, `drizzle-kit generate` the baseline into the empty
   folder, and open the pull request with `check-migrations --squash`.
3. Standalone: the new release adopts the file at its next start.
4. Workers: create the D1 database, deploy (which applies the baseline), import the data,
   then compare row counts per table.

## What each app must change

Both apps are private repositories, so this section stays at the level of the
shared standard.

### The first app

- Drizzle 0.45 → 1.0 rc and Kit 0.31 → 1.0 rc. Its proxy adapter changes to the new executor
  shape and is replaced by `nodeDatabase`; D1 gets `d1Database`.
- Its database type is kept over app-kit's `AppDatabase`. Its error module becomes the import
  of `ConstraintViolation` and `constraintViolationOf`. Its callers keep working if the
  `target` strings are identical on both targets, which the suite holds, including index
  targets.
- Its open lifecycle, applier and temporary database are replaced by `openDatabase`,
  `applyMigrations` and `temporaryDatabase`. `__drizzle_migrations`, the embedded migration
  index and Kit's journal go.
- Its migration history has Kit rebuilds of tables that others reference without an action.
  On D1 those would fail once the referencing rows exist. The squash removes them, with the
  test that holds one of them.
- Its behaviour suite is replaced by `describeDatabaseContract`, run on workerd and on Node.
- Bun goes with #16, so `bun:sqlite` gives way to `node:sqlite`.

### The second app

- Drizzle 0.45 → 1.0 rc and Kit 0.31 → 1.0 rc, from the synchronous bun-sqlite driver to
  `nodeDatabase` and `d1Database`. Every read and write in its store becomes async, not only
  the transaction boundary.
- Its transaction boundary goes, with the unit-of-work handle the store reads its connection
  from. Its saves read the current rows and revision, decide in JavaScript and rewrite. Each
  becomes one batch whose first statement is the `nextRevision` guard on the revision it read,
  followed by the deletes and chunked inserts. A stale save fails as a not-null violation and
  writes nothing. A first save, with no revision row yet, inserts that row with
  `ON CONFLICT DO NOTHING` first. The second app's decision that introduced the boundary needs
  a superseding decision in that app.
- Its open function moves onto `openDatabase` with the journal-mode option and its migrations
  folder as the folder parameter. Its `changed-migration` refusal goes, like the first app's, and
  the CI check replaces it.
- Its migrations are squashed the same way.

### wowget

- Its service applies flat `migrations/*.sql` with `cf` and the string form of
  `readD1Migrations`, which works for its layout. It adopts the standard only if it moves to
  Drizzle (wowget's issue #96). Until then it stays out of the standard and does not run the
  check (D20).

## Decisions

The owner answered the design's open questions on 2026-12-02, each with the design's proposal.
They are logged as D19 to D21 in `docs/decisions.md`.

| Question | Decision | Entry |
|---|---|---|
| Departures from the issue and the plan | All four accepted, including the split by runtime | D19 |
| Where errors are translated | Recognised at the catch site with `constraintViolationOf`; the D1 adapter stays plain Drizzle, and the first app changes its catch sites | D19 |
| Edited migrations | The CI check only (rule 6); no hash table on either target | D20 |
| Foreign keys during Node migrations | On, for parity with D1 | D20 |
| Migrations in the standalone image | Bundled by the build step | D20 |
| Journal mode | An `openDatabase` option, WAL by default | D20 |
| wowget's flat layout | Out of the standard until wowget moves to Drizzle | D20 |
| Rule 5 of the check | Untestable tables are reported, and an app may supply its own row for one | D20 |
| A post-apply check on D1 | `worker.yml` runs `PRAGMA foreign_key_check` after applying and fails the job on any row, before the deploy | D20 |
| Moving data | The D1 HTTP API's export and import, through a small app-kit script; no Wrangler | D21 |
| Remote D1 checks | Run on 2026-12-02, below | |

### The remote D1 check

With the owner's approval, an agent created one throwaway D1 database in the owner's account
on 2026-12-02, ran five checks against it through the D1 HTTP API, and deleted it (a lookup
afterwards returned 404). Every check agreed with workerd:

1. **Constraint errors:** the same SQLite text and `(extended: …)` part for all five kinds,
   single and in a batch, and for a unique expression index. The batch rolled back each time.
   The `CASE` revision guard aborted its batch, and the `changes()` skip inserted in the fresh
   case and not in the stale one. `BEGIN` was refused, and `PRAGMA foreign_keys=OFF` left
   `foreign_keys` at 1.
2. **Kit rebuild of a cascading parent:** the child and grandchild tables were emptied, with
   `foreign_keys=OFF` and with `defer_foreign_keys=ON`. The subtree recipe kept every row,
   `PRAGMA foreign_key_check` was empty, and a later delete still cascaded.
3. **Deferred violation at commit:** a real error (quoted under "Foreign keys in
   migrations"), where local workerd says "internal error". The `NO ACTION` rebuild as Kit
   writes it failed, and with `defer_foreign_keys` on and then off it kept every row.
4. **`cf d1 migrations apply` without `--local`:** atomic per migration.
5. **Bound parameters:** 99 succeeded, 102 failed.

One design change follows: the HTTP API prefixes messages with `[7500]` rather than
`D1_ERROR: `, and a deferred violation adds D1's reset notice in front, so
`constraintViolationOf` finds the constraint text anywhere in the message.

What this does not cover: these checks used the HTTP API, not a Worker's D1 binding, since
reaching the binding remotely needs a deployed Worker. The binding's `D1_ERROR: ` prefix and
its batch behaviour are verified on workerd only. The first app deploy on D1 exercises them.

## Stack

The implementation, stacked on this design's pull request (#22). One logical change each:

| # | Pull request |
|---|---|
| 1 | `/sqlite`: `AppDatabase`, `ConstraintViolation` and `constraintViolationOf`, `nextRevision`, `isStaleRevision`, `changedRows`, `chunkRows`, `MIGRATIONS_TABLE`, `compareMigrationNames`. `drizzle-orm` as an optional exact peer (D22). The consumer test imports the export from the tarball and holds its built files free of `node:` and `cloudflare:` imports. |
| 2 | `/sqlite/node`: `nodeDatabase`, `readMigrations`, `applyMigrations`. |
| 3 | `/sqlite/d1` and `/sqlite/testing`: `d1Database` and `describeDatabaseContract`, run on Node and on workerd in a Vitest project in the Cloudflare pool. |
| 4 | `openDatabase` with its refusals, the pre-migration copy and `adoptBaseline`; `/testing` with `temporaryDatabase`. |
| 5 | `app-kit check-migrations`, its rules as functions in `/sqlite`. |
| 6 | `/sqlite/vitest`: `d1TestMigrations` and `migrationsBefore`. |
| 7 | `worker.yml`: the apply command's folder and pattern, then `PRAGMA foreign_key_check` (D20). |
| 8 | The data move through the D1 HTTP API (D21). |

### For the owner

- **The release** that carries the stack is its own pull request, when the owner wants it.
- **Not verified against real D1:** the remote check's database was deleted, and the approval
  covered that one database. PR 7's post-apply check and PR 8's script are tested locally only,
  and their first real run is an app's first D1 deploy.
- **The global `vp` on the owner's machine** (installed by mise as `npm:vite-plus@latest`) runs
  its own Vitest 5.1.1 for `vp test`, while the project's is the catalog's 5.1.2. The Cloudflare
  pool then fails every test file with "Cannot read properties of undefined (reading
  'config')", in app-kit's `workerd` project and in wowget's service alike. The project's own
  `./node_modules/.bin/vp run verify:full` passes, and wowget's CI on the same setup is green.
  Aligning the global install
  is machine configuration, outside the repositories.

## Spikes

Throwaway, outside the repository, kept with the session notes and not committed: a
`cloudflare.config.ts` with one local D1 binding; Vitest suites in the Cloudflare pool for
the bookkeeping table, foreign keys, the rebuild recipes, a trigger migration and the Drizzle
probe; the same probe on `node:sqlite` through the proxy adapter and the `node-sqlite` driver;
the codecs check; a prototype applier; and the type check. The `cf` and `drizzle-kit`
observations were made by hand in the same project. The cases are described above in enough
detail to redo them.

## Progress log

Active: none. The stack (#30 to #38) is handed over to the owner for review.

- 2026-12-01: design written from the spikes above, then revised after a fresh-context review
  (more spikes: the `changes()` fresh case, batch failures for every kind, codecs, the subtree
  and `NO ACTION` recipes on both targets, triggers). Next: the owner reads it and answers the
  open questions; implementation starts after #16 is merged.
- 2026-12-02: the owner's answers folded in as decisions D19 to D21. Next: the remote D1 check,
  with the owner's go-ahead, once the v0.2 stack (#19 to #26) is merged; then implementation.
- 2026-12-02: rebased on 0.2.0. The remote D1 check ran against a throwaway database, which was
  deleted afterwards; every result matched workerd, and error recognition no longer assumes
  the message starts with `D1_ERROR: `. Next: implementation.
- 2026-12-02: implementation started, as the stack above. PR 1 (#30), `/sqlite`'s core (D22).
  Next: PR 2, `/sqlite/node`.
- 2026-12-02: PR 2 (#31), `/sqlite/node` (D23). Next: PR 3, `/sqlite/d1` and the behaviour
  suite on workerd and Node.
- 2026-12-02: PR 3 (#32), `/sqlite/d1`, `/sqlite/testing`, and the `workerd` Vitest project (D24). The
  suite passes on both targets. Locally, a global `vp` whose own Vitest differs from the
  project's fails every Cloudflare-pool test (wowget's too) with "Cannot read properties of
  undefined (reading 'config')"; the project's `./node_modules/.bin/vp` passes. The plugin's
  `workerd` and `esbuild` need their build scripts allowed in `pnpm-workspace.yaml`, or a fresh
  install fails. Next: PR 4, `openDatabase`, `adoptBaseline` and `/testing`.
- 2026-12-02: PR 4 (#34), `openDatabase`, `adoptBaseline` and `/testing` (D25). Schemas are compared
  through SQLite's pragmas rather than their SQL text. Next: PR 5, `app-kit check-migrations`.
- 2026-12-02: PR 5 (#35), `app-kit check-migrations` (D26). The replay counts a loss only in a
  table the migration does not name, and seeds only ordinary tables. Next: PR 6,
  `/sqlite/vitest`.
- 2026-12-02: PR 6 (#36), `/sqlite/vitest` (D27): `d1TestMigrations` for `vite.config.ts`, and
  `migrationsBefore` in `/sqlite`. The workerd project applies the fixture folder with the
  plugin and holds `d1_migrations` equal to the Node applier's. Next: PR 7, the post-apply
  check in `worker.yml`.
- 2026-12-02: PR 7 (#37), the migration checks in CI (D28): `app-kit check-foreign-keys` as each
  app's `migrate:check` after `migrate:remote`, and the history check against `HEAD^1` on pull
  requests through the app's own `verify`. Tested locally only against D1's recorded output.
  Next: PR 8, the data move.
- 2026-12-02: PR 8, `app-kit d1-data push|pull` (D29), the data move through the D1 HTTP API.
  Tested against a local stand-in for the API only. Next: the owner reviews and merges the
  stack; the release is its own pull request.
- 2026-12-07: the stack (#22, #30 to #38) merged. The 0.3.0 release pull request: the version
  bump and the Unreleased section renamed. Nothing has run against a real D1 database yet; the
  first app to adopt 0.3.0 exercises `d1-data` and `check-foreign-keys` for real.
