# Changelog

One section per release, newest first. Versions are SemVer; while in `0.x`, a breaking change
bumps the minor version. "Upgrade" lists what an app must do when it bumps to that release,
besides bumping the version and running the install and `kit:sync`.

## Unreleased

`/auth` on Hono 5 (#42). Its plan is `docs/plans/auth.md`.

- **vite-plus 1.10.0** (D33): the peer dependency, and app-kit's catalog with `vite` at
  `@voidzero-dev/vite-plus-core@8.4.2000`, the core vite-plus 1.10.0 depends on. vite-plus 1.9.0
  and 1.10.0 work; what broke the workerd tests (wowget#109) was a catalog whose `vite` stayed
  at the core of 1.8.0. pnpm then installs two instances of Vitest 5.1.2: `vp test` sets the
  runner up in vite-plus's, and the Cloudflare plugin loads the test files against the other.
- **`describeDatabaseContract`'s error** for Vitest without runner state names all three
  causes: app-kit not inlined, two Vitest instances, or a global vite-plus from npm running its
  own Vitest.
- **`@axelekwall/app-kit/auth`** (D34): the first app's auth module, unchanged in behaviour,
  with the app's name in place of the first app's. `createAuth({ db, masterKey, publicUrl, app })` and
  `useAuth(app, auth)`; `readAuthConfig(settings, { dev })` for `AUTH` and `MASTER_KEY`. Its
  tables are `migrations/auth/20261214120000_auth/`, which an app copies into its own
  migrations.
- **`@axelekwall/app-kit/server`** (D34): `hostCheck`, `frameAncestorsNone`, `bodyLimitOf` and
  `errorBody`, and the order they go in before `useAuth` and the app's routes.
- **`@axelekwall/app-kit/testing`**: `authRequest`, `sessionCookieOf`, `errorCode` and
  `TEST_MASTER_KEY` for tests of routes behind `/auth`.
- **App scopes as a table of rules** (D35): `createAuth({ scopes, protect })` takes the app's
  own scopes as data, each a list of `{ methods, path }` rules with an exact path or one ending
  in `/*`, inside `/api`, `/mcp` or a prefix listed in `protect`. The names are a typed union; the table is checked at setup; keys with an app scope are
  Bearer-only, and the Access page offers them.
- **`issueKey(auth, { name, scope, expiresAt })` and `revokeKey(auth, id)`** (D35), for an app
  route that manages keys, with `requireMaster()` as the guard that route must use.
- **The principal in handlers** (D35): `c.var.principal`, typed with the app's scopes through
  `AuthEnv<S>`.
- **Last-used writes are skipped** for a Bearer key used within the last minute (D35).
- **`hono` 5.0.3 is an optional peer dependency**, needed by an app that imports `/auth` or
  `/server`. `uqr` is a dependency, for the Access page's QR code.
- **The `Active:` line names the agent only** (D37), in the shared block: `Active: Claude Code.`
  or `Active: none.`, never a machine, a folder or a session.
- **`check-migrations` holds the history locally too** (#45, D38): without `--base`, to the
  merge-base with `origin/main`, where that ref exists. It prints what the history was held to,
  or why it was not checked.
- **`check-migrations` seeds a table with `CHECK (x IN (…))`** (#45, D38) with a value from the
  list, so the table no longer needs a row in the `--rows` file.
- **`check-migrations` warns about a primary key that can hold NULL** (#45, D38), as Drizzle Kit
  1.0 writes a text key. A warning does not fail the check. `checkPrimaryKeys` in `/sqlite/node`
  is the rule. `openDatabase` and `adoptBaseline` report a file whose keys differ from the
  baseline's in this (`warnings`, `keyDifferences`) and adopt it as before.
- **D1's limits on Node** (#47, D39): `D1_LIMITS` in `/sqlite` holds D1's 100 bound parameters,
  100 KB statement and 2 MB value or row, and `openDatabase` and `nodeDatabase` take them, or any
  of `node:sqlite`'s limits, as `limits`. `temporaryDatabase` applies them by default.
- **`openDatabase` takes `synchronous`** (#47, D39): `normal`, `full` or `extra`. The default is
  `full` with `journalMode: "delete"`, and `normal` with WAL, as before.
- **`openDatabase` no longer creates a file that went away while it was opened** (#47, D39): it
  refuses it as `absent`.
- **A retry copies the file again when it changed** (D39): `openDatabase` reused the pre-migration
  copy of an earlier attempt, without what was written since. It now keeps the earlier copy only
  when the file still holds the same.
- **A `locked` refusal** (#47, D39) from `openDatabase` when another connection keeps the file
  from being read or switched to the journal mode, with the next step in `describeRefusal`.
- **A batch that only reads no longer takes the write lock** on Node (#47, D39).
- **The shared agent workflow knows a declared automated review** (D41, in place of D7). Where
  the repository's or workspace's instructions hold the line
  `Automated review: <reviewer>. Request with <how>.`, the agent asks for that review
  once the findings of its own are handled, waits for it, and handles its findings like any review
  thread. Without the line nothing changes.
- **What the first apps had to find by hand** (#49): the app standard has a squash recipe, from
  Drizzle Kit 0.x's flat files to the baseline, and what to know about workerd in tests, secrets
  in tests, Drizzle Kit in nested worktrees and Static Assets' headers. The README lists what the
  `tsconfig` base asks of an app's code.

### Upgrade

- After `kit:sync`, trim any `Active:` line in the app's plans that names a machine, a folder
  or a session to the agent's name, or to `Active: none.`.
- **`verify` now fails locally on a changed, removed or out-of-order migration**, in a checkout
  with an `origin/main`. It compares with the commit the branch started from, so a migration
  merged since is still found only by CI. On a branch that squashes the migrations, run it as
  `APP_KIT_MIGRATIONS_SQUASH=1 vp run verify`; the pull request still needs its label. On a
  branch stacked above a squash, name the branch below instead:
  `APP_KIT_MIGRATIONS_BASE=<branch> vp run verify`.
- **The shared block has new wording on automated reviews**: `vp run kit:sync` writes it. A
  repository with such a review adds the line `Automated review: <reviewer>. Request with <how>.`
  to its own part of `AGENTS.md`, or its workspace's instructions hold it.
- **An app still moving onto the `tsconfig` base** changes code for `exactOptionalPropertyTypes`,
  `erasableSyntaxOnly` (no parameter properties) and `verbatimModuleSyntax`, sets its own `lib`
  in a Worker, since the base's has the DOM, and uses `.ts` extensions and
  `with { type: "json" }` in files Node runs directly. The README's "Adopting the kit" says how.
- **After changing `ci` in `app-kit.json`**, `"deploy": true` included, run `vp run kit:sync`:
  the workflow holds the values, and the old ones apply until it is rewritten.
- **`check-migrations` prints a warning for each primary key that can hold NULL.** Nothing has
  to change. To clear one, write `NOT NULL` on the key in a migration that is not applied yet,
  or in the table's next rebuild; never edit an applied migration.
- **A Node test on `temporaryDatabase` can now fail with "too many SQL variables" or "string or
  blob too big".** The statement would have failed on D1: split it with `chunkRows`, or store
  less in one value. A test that means to exceed D1's limits, or an app that never runs on D1,
  passes `limits: {}`. A `describeDatabaseContract` run on `temporaryDatabase` sets
  `limitsBoundParameters: true`.
- **An app with `journalMode: "delete"`** now syncs every commit to disk, and writes are slower.
  A power loss can still undo a commit made just before it, when the journal's removal had not
  reached the disk: `synchronous: "extra"` waits for that too. `"normal"` keeps the old behaviour.
- **An app that switches on `refusal.kind`** adds `locked`. It replaces an error thrown when the
  journal mode could not be switched or the file was locked while it was opened, and an
  `unreadable` refusal for a file that was only locked.
- A `--rows` file that only gives a row to a table with a `CHECK (x IN (…))` can go, if the check
  passes without it.

- In `pnpm-workspace.yaml`, set the catalog's `vite-plus` to `1.10.0` and its `vite` to
  `npm:@voidzero-dev/vite-plus-core@8.4.2000` in the same change, then `pnpm install`.
  The `vite@*` override must be `"catalog:"`, as app-kit's is, not a version of its own.
  `pnpm why vitest` should show one Vitest. A later bump moves both: the core is
  `pnpm view vite-plus@<version> dependencies.vite`. A Dependabot pull request that bumps
  `vite-plus` alone leaves the core behind and fails the workerd tests.
- With a Dependabot npm entry, add `vite-plus` to its `ignore` list and bump the pair by hand.
- vite-plus 1.10.0 brings Oxlint 1.97 and Oxfmt 0.82. Oxfmt formats a negated multi-line
  condition as `if (!(`, which `vp check --fix` applies. Oxlint's
  `typescript/no-meaningless-void-operator` warns on `void` before an expression that is not a
  call, and its fix leaves an unused expression that `no-unused-expressions` warns on. Where
  `void` marks a value only the type checker reads, keep it and disable the first rule for that
  line or file, as app-kit's `src/sqlite/database.test.ts` does.
- An app that imports `/auth` or `/server` pins `hono` at 5.0.3; `/auth` also needs the app's
  own `drizzle-orm`.
- An app that adopts `/auth` copies `migration.sql` from the package's
  `migrations/auth/20261214120000_auth/` into a new folder of its own migrations,
  `<timestamp>_auth/`, with a 14-digit timestamp later than its newest migration (a new app
  can keep the shipped name), or into its baseline. `check-migrations` refuses a folder that
  sorts before the newest migration on the base branch, as the shipped name would in an app
  with newer migrations. A database records a migration by its folder's name, so the name is
  the app's to choose. An app with the first app's tables already has them.
- `createAuth` takes the app's name, which issued keys start with, and `title`, the name its
  pages show, which defaults to the app's name.
- `readAuthConfig`'s `dev` is the Workers dev server's flag. A standalone Node entry point keeps
  its own rule for `AUTH=none` on a loopback `HOST` until `/runtime` is extracted.
- Setting `/auth` up, in the Worker entry or wherever the app composes its Hono app, in the
  order `/server` documents:

  ```ts
  const dev = import.meta.env.DEV && import.meta.env.MODE === "development"
  const read = readAuthConfig(env, { dev })
  // On !read.ok, refuse every request with read.problems.
  app.use(frameAncestorsNone())
  app.get("/healthz", …)
  app.use(hostCheck({ publicUrl, allowLoopback: dev }))
  if (read.ok && read.config.mode === "keys") {
    const auth = await createAuth({ db, masterKey: read.config.masterKey, publicUrl, app: "<app>" })
    useAuth(app, auth)
  }
  // then the app's routes
  ```

**The first app** (swapping its copy for the import is its own pull request, after the release):

- Delete `src/auth/` and import from `@axelekwall/app-kit/auth`; pass its current name as `app`
  and its display name as `title`, so its keys, hashes, cookie and pages stay as they are. Its tables
  already exist: copy nothing. Its `access_keys` keeps `CHECK (scope IN ('read', 'write'))`,
  which is fine until it adds an app scope; the planned `peer` scope (with `protect: ["/peer"]`) then needs a migration
  that rebuilds `access_keys` without that check, as `migrations/auth/` has it.
- Its Host check and frame policy can come from `@axelekwall/app-kit/server`; its `/healthz`,
  request log and body limits for its own routes stay its own.
- Move `hono` to 5.0.3. Its `@hono/node-server` 2.1.11 already accepts Hono 5 as a peer.
- Its auth tests become the app's own tests of its routes, with `authRequest`,
  `sessionCookieOf` and `errorCode` from `@axelekwall/app-kit/testing`.

**wowget's admin Worker:**

- Copy `migrations/auth/20261214120000_auth/` into the admin's migrations, or into its
  baseline before its first deploy.
- `createAuth({ app: "wowget", … })`, with the admin's `PUBLIC_URL` and its `MASTER_KEY` secret.
- The release workflow publishes with an issued key: either `write`, or an app scope that
  allows only the publish route, such as
  `scopes: { release: [{ methods: ["POST"], path: "/api/<the publish route>" }] }` (or a route
  outside `/api` with its prefix in `protect`), issued on the
  Access page, so it can be revoked and rotated there.

**The second app's hosted mode:**

- Copy `migrations/auth/20261214120000_auth/` into its migrations, and set up `/auth` as
  above with its own name as `app`. `vp run dev` keeps running with `AUTH=none` through
  `readAuthConfig`'s `dev`.

## 0.3.1

Fixes found by the apps' moves to 0.3.0 (#43 to #49). Its plan is `docs/plans/v0.3.1.md`.

- **`openDatabase` prunes only its own copies** (#43, D30): `<stem>.before-<migration
  folder>-<13-digit ms><ext>`, for a folder among the migrations it was given. An app's own
  file with a similar name, such as `app.before-reset-2.sqlite`, is no longer deleted.
  `preMigrationCopies` takes the migrations as an optional second argument.
- **`workerPlugins(env, plugins)`** in `@axelekwall/app-kit/vite-plus` (#44, D31): the
  Cloudflare Vite plugin through Vite+'s `lazyPlugins`, and not in `test` or `standalone` mode.
  The plugin empties `.cloudflare/output` whenever a config resolves as a build, which `vp
  check`, `vp lint` and `vp fmt` do, so the build `deploy:check` reads could be gone.
- **`worker.yml` runs `deploy:check` whenever the app has it** (#44, D31), with deploys on or
  off. The dry run needs no credentials. With deploys on, a missing script still fails the job.
- **The history rule of `check-migrations` sees more of the base** (#45, D32): Drizzle Kit
  0.x's flat `<dir>/*.sql` files, and, when the folder holds no migrations on the base, those of
  a migrations folder that has since left the app. Squashing either away now needs `--squash`
  (the `squash-migrations` label in CI), and editing a flat migration is refused.
- **`<database-id>`** (#46): the app standard's `migrate:remote` and `migrate:check`, and
  `check-foreign-keys`' usage, take the D1 database's id, since `cf` 1.0.0-rc.6 refuses a name.
  The standard shows the id passed through `ci.variables`.
- **`scripts/pr-reviews.ts` reads every review thread** (#48), a page of 100 at a time; it
  stopped at the first 100. `kit:sync` writes the new copy.

### Upgrade

- The dependency: the tarball URL becomes
  `https://github.com/axelekwall/app-kit/releases/download/v0.3.1/app-kit-0.3.1.tgz`.
- An app that passes `copiesKept: Number.MAX_SAFE_INTEGER` to keep its own files can drop it.
- After a squash, the copies taken before the old migrations are no longer pruned. Delete them
  by hand once they are not needed.
- **An app with the Cloudflare Vite plugin** adds it through the gate, with `vite.config.ts` as
  a config function: `defineConfig((env) => ({ plugins: [...workerPlugins(env, () =>
  [cloudflare()])] }))`. An app with a gate of its own can keep it, but one that allows only
  `production` builds no Worker in another mode, such as `cf build --mode staging`.
- **An app whose `migrate:remote` or `migrate:check` names its database** passes the id
  instead, from a repository variable through `ci.variables` (the app standard's Build and CI).
- **An app with deploys off and a `deploy:check` script** now has it run on every pull request,
  so its `verify:full` must build the Worker first, and the script must pass with deploys off:
  a guard that refuses while `ci.deploy` is false belongs on the deploy script, not on
  `deploy:check`. An app without the script is unchanged.

## 0.3.0

The database contract (#17, D19 to D27). Its plan is `docs/plans/db-contract.md`.

- **`@axelekwall/app-kit/sqlite`**: `AppDatabase`, the async Drizzle database with `batch` and
  without `transaction`; `ConstraintViolation` and `constraintViolationOf`, which recognise the
  five constraint kinds from D1's and `node:sqlite`'s errors; `nextRevision`,
  `isStaleRevision` and `changedRows` for guarded batches; `chunkRows` and
  `MAX_BOUND_PARAMETERS`; `MIGRATIONS_TABLE` and `compareMigrationNames`. `drizzle-orm`
  `1.0.0-rc.6` is an optional exact peer dependency.
- **`@axelekwall/app-kit/sqlite/node`**: `nodeDatabase`, the contract over a `node:sqlite` file
  (Drizzle's proxy driver with the node-sqlite codecs, batches in `BEGIN IMMEDIATE`);
  `readMigrations` and `applyMigrations`, which keep `d1_migrations` as `cf` does, with foreign
  keys on, and roll back a migration that leaves broken references (D20, D23). `openDatabase`,
  the standalone build's open lifecycle: refusals that leave the file unchanged, a
  `VACUUM INTO` copy before migrating, a WAL or rollback journal, and `adoptBaseline`, which
  moves a file built by the migrations before a squash onto the squashed baseline (D25).
- **`app-kit check-migrations [--dir] [--base] [--squash] [--rows]`**: the migration standard's
  check. It refuses a layout `cf` would not apply, two migrations with one timestamp,
  `PRAGMA foreign_keys`, transaction statements, and statements over 100 KB. It replays the
  migrations with a row in every table and refuses one that deletes rows or clears references
  through a foreign key action in a table it does not name, breaks a reference or fails. With
  `--base`, it refuses a changed, removed or out-of-order migration; `--squash` allows the
  squash itself. The rules are functions in `/sqlite` (`checkLayout`, `checkStatements`,
  `checkHistory`, `splitStatements`) and `/sqlite/node` (`replayMigrations`) (D26). Without
  `--base`, it takes `APP_KIT_MIGRATIONS_BASE` and `APP_KIT_MIGRATIONS_SQUASH`, which
  `worker.yml` sets on a pull request (D28).
- **`app-kit d1-data push <file> <database-id>` and `pull <database-id> <file>`**: move an
  app's rows between a standalone file and an empty D1 database through the D1 HTTP API's
  import and export, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the
  environment. Both sides need the schema from the same migrations; the move checks every
  table's row count afterwards, and a pull writes nothing unless its rows keep every reference
  (D21, D29).
- **`app-kit check-foreign-keys <database>`**: `PRAGMA foreign_key_check` on a D1 database
  through `cf d1 query`, failing on any row and on any answer it cannot read (D28).
- **`worker.yml`** checks out two commits deep and, on a pull request, gives the app's
  `verify:full` the base to hold the migration history to; the label `squash-migrations` allows
  the squash. On a push to `main`, it runs `vp run migrate:check` after `migrate:remote` and
  before the deploy (D28).
- **`@axelekwall/app-kit/sqlite/vitest`**: `d1TestMigrations`, the migrations for a workerd
  test's Miniflare binding, read as `cf` reads Drizzle Kit's folders and refusing an empty list.
  `@cloudflare/vitest-plugin` `1.10.0` is an optional exact peer dependency. `/sqlite` gains
  `migrationsBefore`, which splits the migrations for a test of one of them (D27).
- **`@axelekwall/app-kit/testing`**: `temporaryDatabase`, a migrated file in a temporary
  directory with a second connection on request.
- **`@axelekwall/app-kit/sqlite/d1`**: `d1Database`, Drizzle's D1 driver typed as the contract.
- **`@axelekwall/app-kit/sqlite/testing`**: `describeDatabaseContract`, the behaviour suite
  (values, the five constraint kinds alone and in batches, rollback, the revision guard, the
  `changes()` skip, `changedRows`, the parameter limit), with its schema and teardown. app-kit
  runs it on Node and on workerd against a local D1 database (D24).

### Upgrade

- The dependency: the tarball URL becomes
  `https://github.com/axelekwall/app-kit/releases/download/v0.3.0/app-kit-0.3.0.tgz`.
- An app on the migration standard runs `app-kit check-migrations` in `verify` (D26). In CI it
  is then held to the pull request's base with no change to the app's workflow (D28). Do not
  pass `--base` in the script: CI fetches only the merge commit and its parents.
- **Every app that deploys adds `migrate:check`**: `app-kit check-foreign-keys <database>`,
  naming the database its `migrate:remote` applies to. `worker.yml` runs it on every push to
  `main` that deploys, and the job fails without it.
- `migrate:remote` applies the Kit 1.0 layout: `cf d1 migrations apply <database> --dir
  migrations --pattern 'migrations/*/migration.sql'` (the app standard's Build and CI table).
- An app that runs `describeDatabaseContract` adds `server: { deps: { inline:
  ["@axelekwall/app-kit"] } }` to the `test` block of `vite.config.ts`, so the suite and its
  tests share one Vitest (D24).
- An app's workerd tests take their migrations from `d1TestMigrations(import.meta.dirname)` in
  `vite.config.ts`'s Miniflare bindings, in place of `readD1Migrations`, and an app with
  `@cloudflare/vitest-plugin` installed must run `1.10.0`.
- An app with `drizzle-orm` installed must run `1.0.0-rc.6`: pnpm checks an optional peer's
  version when it is installed, and reports an older Drizzle as an unmet peer.

## 0.2.0

The Workers direction (#16, D12 to D18).

- **pnpm, Node 26 and Vite+ replace Bun and Biome** (D12). `vp check` runs Oxfmt, Oxlint and the
  type checks; `vp test` runs Vitest. The commands in the shared blocks are `vp run …`,
  `pnpm install` and `node scripts/pr-reviews.ts`.
- **The package ships JavaScript built by `vp pack`** (D13), since Node does not strip types
  inside `node_modules`. `bin` and the exports point at `dist/`.
- **Each release attaches the built package as a tarball** to its GitHub release, and apps
  depend on that URL instead of a git tag (D18). `release.yml` runs the full gate before it
  releases.
- **`@axelekwall/app-kit/vite-plus`** exports the shared `fmt` and `lint` blocks (D14), in place
  of `@axelekwall/app-kit/biome.json`, which is removed. `vite-plus` is an exact peer dependency.
- **`@axelekwall/app-kit/tsconfig.json`** no longer sets `types` (it named `bun`), and adds
  `erasableSyntaxOnly`, which Node's type stripping needs.
- **`.github/workflows/worker.yml` replaces `image.yml`** (D15): the gate, a deploy dry run, and on
  `main` the D1 migrations and the deploy, each one of the app's scripts; the standalone image
  is opt-in.
- **Sync works on the repository** (D16): apps in subdirectories, several apps per repository,
  one workflow per app, `ci.deploy` and `ci.variables`. It refuses to overwrite a workflow it
  did not write, and removes one no app writes any more.
- **The managed tests** run on Vitest: `tests/toolchain.test.ts` replaces
  `tests/bun-version.test.ts`.
- **The app standard and the plan** are in this repository: `docs/app-standard.md` and
  `docs/plan.md` (D17).

### Permission changes

- `Bash(pnpm *)`, `Bash(vp *)`, `Bash(vpx *)` and `Bash(node *)`, each with its `mise exec --`
  form, replace `Bash(bun *)`, `Bash(bunx biome *)` and `Bash(mise exec -- bun *)`.
- `pnpm publish`, `vp pm publish` and `npm publish` are denied, each with its `mise exec --` form,
  in place of `bun publish`.

### Upgrade

For the first and second apps, as part of each app's move to Workers, in its own repository:

- The dependency: replace `github:axelekwall/app-kit#v0.1.2` with the release's tarball URL,
  `https://github.com/axelekwall/app-kit/releases/download/v0.2.0/app-kit-0.2.0.tgz` (README,
  "Using it in an app").
- The toolchain: `pnpm-workspace.yaml` with the `vite-plus` catalog and overrides from app-kit's
  own, `.node-version`, `packageManager` (pnpm), `engines.node`, and `mise.toml` pinning Node and
  pnpm if the app keeps one. Delete `.bun-version`, `bun.lock` and `bunfig.toml`.
- Replace `biome.json` with `fmt` and `lint` from `@axelekwall/app-kit/vite-plus` in
  `vite.config.ts`, keeping what the app added: layer fences become Oxlint rules or overrides.
  Pin `vite-plus` to app-kit's peer version, and move it in step with app-kit from then on.
- `tsconfig.json`: set `types` (`@cloudflare/workers-types`, `node`) in the app, since the base no
  longer does.
- The workflow: `ci.deploy` defaults to on, so the app needs the `verify:full`, `deploy:check`,
  `migrate:remote` and `deploy:prebuilt` scripts before it syncs, or `"deploy": false` until
  then. `ci.image` now defaults to off: an app that publishes its image sets `"image": true`,
  and its Dockerfile builds the app itself, since the workflow no longer compiles a binary. The
  repository needs the secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- The checks are `ci / verify`, `ci / image` and `ci / publish` (was `ci / image-smoke`).
- The command block: `vp run …` lines, matching `package.json`'s scripts.
- Delete `tests/bun-version.test.ts`: sync no longer writes it and does not remove it, and it
  imports `bun:test`.
- `vp run kit:sync`, then `vp run verify:full`.

wowget adopts the kit for its `admin/` app; the README's "Adopting the kit" covers an app in a
subdirectory.

## 0.1.2

The rules both apps follow, a fresh-context review, and narrower shared permissions (D8 to D11).

- **A fresh-context review** after the agent's own pass: the diff goes to a reviewer with a
  fresh context, briefed with the plan section and the rules but not the author's conclusions,
  and the stack summary lists every finding and how it was handled (D8). In `CLAUDE.md` it is
  a subagent started with the Agent tool.
- **Shared workflow rules** (D10): `verify` before every commit and the gate's output shown in
  reports; one worktree per stack, with its own `bun run setup` when it sits inside the
  repository; replaying a stack with `git rebase --onto` after a squash merge, or merging a
  stack GitHub tracks in one action; the browser check at 1280 and 390 pixels, light and dark,
  and on the keyboard, on the worktree's own database, with the tool the app names; pull
  request descriptions that name the plan section and the browser check; the decision log the
  app names; and the dev-server override covering other long-running processes.
- **The block's first section, "The shared workflow"**, says what app-kit owns, how `kit:sync`
  and `app-kit.json` work and how to upgrade. The `scripts/pr-reviews.ts` usage moved into
  "Stacks and handover".
- **`.claude/settings.json` refuses the irreversible forms of routine commands** (D9), listed
  below. `app-kit sync` keeps the package's `ask` and `deny` rules beside the app's extra
  `allow` entries, and writes the file as Biome formats it.
- **The generated `ci.yml`** words the comment on `packages: write` for the image jobs on or
  off. Its call to `image.yml` stays pinned by tag (D11).
- **The README** carries the adoption and upgrade steps, with two additions: the `tsconfig.json`
  options Bun reads (`jsx`, `jsxImportSource`, `paths`) stay in the app, since Bun ignores an
  `extends` by package name (D2), and Dependabot ignores `axelekwall/app-kit*`.

### Permission changes

In the shared `.claude/settings.json`, which `kit:sync` writes into each app:

- **Removed from `allow`:** `Bash(git stash *)`.
- **Added to `allow`:** `Bash(git stash push *)`, `Bash(git stash list *)`,
  `Bash(git stash show *)`, `Bash(git stash apply *)`. A bare `git stash` and `git stash pop`
  now prompt.
- **New `ask`:** `Bash(gh api * -X*)`, `Bash(gh api * --method*)`, `Bash(gh api *graphql*)`: a
  `GET` widened by a later method flag, or a GraphQL call, prompts instead of running.
- **New `deny`:**
  - force pushes: `Bash(git push --force *)`, `Bash(git push * --force)`,
    `Bash(git push * --force *)`, `Bash(git push -f *)`, `Bash(git push * -f)`,
    `Bash(git push * -f *)`, `Bash(git push * +*)`. `--force-with-lease` is still allowed;
  - remote deletes: `Bash(git push *--delete*)`, `Bash(git push -d *)`, `Bash(git push * -d *)`,
    `Bash(git push * -d)`, `Bash(git push * :**)`, `Bash(git push *--mirror*)`,
    `Bash(git push *--prune*)`;
  - tag pushes and skipping the hook: `Bash(git push *--tags*)`,
    `Bash(git push *--follow-tags*)`, `Bash(git push *--no-verify*)`;
  - the shared stash: `Bash(git stash drop *)`, `Bash(git stash clear *)`;
  - switches that discard changes or reset a branch: `Bash(git switch *--discard-changes*)`,
    `Bash(git switch *--force*)`, `Bash(git switch -f *)`, `Bash(git switch * -f)`,
    `Bash(git switch * -f *)`, `Bash(git switch -C *)`, `Bash(git switch * -C *)`,
    `Bash(git checkout -b * -f)`, `Bash(git checkout -b * -f *)`,
    `Bash(git checkout -b *--force*)`;
  - `Bash(gh pr comment *--delete-last*)`, `Bash(bun publish *)` and
    `Bash(mise exec -- bun publish *)`.
- **Unchanged:** every other entry, including `Bash(git push *)`, `Bash(git switch *)`,
  `Bash(git checkout -b *)`, `Bash(bun *)`, `Bash(gh pr edit *)` and `Bash(gh pr comment *)`,
  and each app's own entries from `app-kit.json`. A pushed tag by name, `git -C . push` and
  combined short flags such as `-uf` are not matched: the rules catch slips, not every
  spelling.

Deny rules hold in every permission mode, so the owner runs a refused command in a terminal,
not through Claude Code in the app. Claude Code prints a startup notice for
`Bash(git push * :**)` saying it matches as a wildcard, which is the intent.

### Upgrade

Both apps, in the bump pull request:

- Bump the tag to `#v0.1.2`, then `bun install` and `bun run kit:sync`: the blocks,
  `.claude/settings.json` and `ci.yml` (its tag and one comment) change.
- Delete the text that the block now carries, which sync does not touch because it is outside
  the block: the `bun scripts/pr-reviews.ts [<pr>…] …` sentence in the commands section, and
  the paragraph describing the shared agent workflow, its managed files, `kit:sync`,
  `app-kit.json` and upgrading. Keep any sentence in that paragraph that is the app's own,
  such as what its `biome.json` and `tsconfig.json` add to the bases.
- Re-read the app's own sections against the new block and drop what it now says, keeping
  what still differs. The block defers to the app's own sections on the decision log and the
  browser tool, so those stay or move there.

The first app:

- Its decision log (`docs/decisions.md`, next free D-number) and browser tool (`playwright-cli`)
  are the block's defaults: nothing to name.
- The Rules bullet on the self-review's layering and persistence checks: make it cover the
  fresh-context review's brief too, as those are "the rules to check it against".
- `CLAUDE.md`'s "In this repository" section stays (the dev server, D21).

The second app:

- In `AGENTS.md`'s section on where its practice differs from the shared workflow, drop what the
  block now says: the review subagent, pull request descriptions, the browser walk's
  checklist, and from the gate and the worktree bullets the parts the block carries (`verify`
  before every commit, the output shown, one worktree per stack with `setup` and `verify`
  first, the `rebase --onto` replay).
- Keep there, as the app's own: the section's opening sentences, which make it take
  precedence; the decision log (per-slice logs, numbers reserved on `main` under D18, the
  `Owner review:` line), which the block defers to; the plans without a progress log until
  the next brief; the current brief naming the browser tool, which the block also defers to;
  and the pre-push hook bullet. Two of its rules differ from the block and stay only if
  the app keeps the practice: one commit per logical unit, and review follow-ups landing as
  one step on top, where the block fixes findings in the pull request they belong to.
- In the `## Worktrees` section, drop the paragraph the block now carries (`setup` then
  `verify`, and Bun walking up to the parent checkout's `node_modules`). Keep the rest: never
  symlink `node_modules`, hooks, `.data/`, the port, and never nesting worktrees.
- Remove `CLAUDE.md`'s Claude-specific section for the app: the block now carries all four
  of its bullets (`bun run setup` in an inside-repository worktree, the review subagent,
  long-running processes, and the browser tool the repository names).
- The Bun pin stays at 1.3.13: `app-kit sync` from this release runs on it, and nothing in the
  release needs a newer Bun.

An app adopting the kit at this release follows the README's "Adopting the kit" with `#v0.1.2`.

## 0.1.1

No automated pull request review (D7).

- The `template:agent-workflow` block in `AGENTS.md` no longer says Codex reviews each pushed
  pull request: the agent's own review of its diff is the only one before the owner's, and the
  stack summary lists review findings from whoever left them.
- `scripts/pr-reviews.ts` lists and answers review threads from anyone. It no longer prints
  each pull request's latest Codex note, and its `--json` output drops `latestCodexNote`.

### Upgrade

- The sentence on `bun scripts/pr-reviews.ts` in `AGENTS.md`'s commands section is outside the
  synced block. Drop "(Codex's included)" from it by hand, as app-kit's own file has it.
- An app adopting the kit at this release follows the steps under 0.1.0 with `#v0.1.1`.

## 0.1.0

The agent workflow, the configuration bases and CI. No application code yet.

- `@axelekwall/app-kit/biome.json` and `@axelekwall/app-kit/tsconfig.json`, the Biome and
  TypeScript bases for `extends`.
- `app-kit sync` and `app-kit check`: the `template:agent-workflow` blocks in `AGENTS.md` and
  `CLAUDE.md`, and the managed files `.githooks/pre-push`, `scripts/pr-reviews.ts`,
  `.claude/settings.json`, `tests/agents-commands.test.ts`, `tests/bun-version.test.ts` and
  `tests/app-kit.test.ts`. `app-kit.json` holds the app's extra permission entries and its
  `ci` values.
- `.github/workflows/image.yml`, the reusable workflow: verify, the image smoke test and the
  arm64 push to GHCR. Sync writes the app's `ci.yml` to call it at the same tag.

### Upgrade

Adopting the kit, in one pull request:

1. Add `"@axelekwall/app-kit": "github:axelekwall/app-kit#v0.1.0"` to `devDependencies`, and
   a `"kit:sync": "app-kit sync"` script, documented in `AGENTS.md`'s command block.
2. Put the `template:agent-workflow` begin and end markers around the shared sections of
   `AGENTS.md` and `CLAUDE.md`, as app-kit's own files have them. Text outside them stays the
   app's.
3. Add `app-kit.json`: `permissions.allow` for entries the app needs beyond the shared list,
   and `ci` with at least `app`. `"image": false` for an app without a Dockerfile.
4. `"extends": ["@axelekwall/app-kit/biome.json"]` in `biome.json` and `"extends":
   "@axelekwall/app-kit/tsconfig.json"` in `tsconfig.json`, keeping only what the app adds.
5. `bun run kit:sync`, then `bun run verify:full`. Review the diff: the sync replaces the
   blocks and managed files whole.
