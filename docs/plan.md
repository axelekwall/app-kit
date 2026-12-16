# Plan

How the [app standard](app-standard.md) reaches the apps that follow it. The standard says what
an app is. `@axelekwall/app-kit` is one versioned package that carries it to every app: the
shared code, the base configuration, the CI workflow and the agent workflow. An app upgrades by
bumping one version. Two private apps, the first app and the second app, come first; wowget's admin is the
third.

Each phase has its own plan in [plans/](plans/), with a progress log. This file holds the
direction across phases.

## What is shared, and how

| Layer | Contents | Mechanism |
|---|---|---|
| Agent workflow | The `template:agent-workflow` blocks in `AGENTS.md` and `CLAUDE.md`, `.claude/settings.json`, `scripts/pr-reviews.ts`, `.githooks/pre-push`, the managed tests | Written into the repository by `app-kit sync`; a test fails on drift |
| Tool configuration | The Vite+ `fmt` and `lint` blocks, the `tsconfig` base | Imported in `vite.config.ts`; `extends` |
| CI and deploy | The gate, the deploy dry run, D1 migrations and the deploy; the optional standalone image | A reusable workflow at the package's tag |
| Infrastructure code | The database adapters and migrations, runtime entry points, server middleware, auth, test helpers | Imported from the package's subpaths |

Each app keeps:

- **Its domain and application code, including the small values.** `LocalDate`, `Money`,
  `Result` and `uuidv7` stay copied, so each domain layer imports only its own modules.
- **Its schema and migrations.** The database belongs to the app. The auth tables ship with
  the package as SQL migration files the app copies into its own `migrations/` (#18).
- **Its product documents:** spec, decisions, plans, `PRODUCT.md`, `DESIGN.md`.

## The package

One repository, `axelekwall/app-kit`, and one package, `@axelekwall/app-kit`. It ships
JavaScript built by `vp pack`, with declarations, because Node does not strip types inside
`node_modules` (D13). Each release attaches the built package to its GitHub release as a
tarball, which apps install by URL (D18); npm stays possible later without changing imports.

| Export | Contents | Runs on | Status |
|---|---|---|---|
| `/vite-plus` | `fmt` and `lint` for `vite.config.ts` (D14); `workerPlugins` (D31) | Vite+ | 0.2; `workerPlugins` 0.3.1 |
| `/tsconfig.json` | The TypeScript base | | 0.1 |
| `/sync`, `bin: app-kit` | `sync` and `check` (D4, D16); `check-migrations` (#17, D26), `check-foreign-keys` (#17, D28), `d1-data` (#17, D21, D29) | Node | 0.1; `check-migrations`, `check-foreign-keys` and `d1-data` 0.3 |
| `/sqlite` | The database contract: `AppDatabase`, constraint recognition, the revision guard, chunking, the migration order ([#17](https://github.com/axelekwall/app-kit/issues/17), [plan](plans/db-contract.md)) | Workers, Node | 0.3 |
| `/sqlite/node` | `nodeDatabase`, `readMigrations`, `applyMigrations`, `openDatabase`, `adoptBaseline` (#17) | Node | 0.3 |
| `/sqlite/d1` | `d1Database` (#17) | Workers | 0.3 |
| `/sqlite/testing` | `describeDatabaseContract`, the behaviour suite (#17) | Workers, Node (Vitest) | 0.3 |
| `/sqlite/vitest` | `d1TestMigrations` (#17, D27); `migrationsBefore` is in `/sqlite` | Vite+ | 0.3 |
| `/runtime` | A Workers entry point; a Node entry point with config parsing and refusals, the listener, SIGTERM shutdown, the dev port and static files | Workers, Node | Planned |
| `/server` | Host check, `frame-ancestors`, body limits and their order (D34); `/healthz` and request logs stay with the app until `/runtime` | Web APIs, Hono | Unreleased |
| `/auth` | HKDF purposes, keys, sessions, scopes, middleware, sign-in and Access pages, the tables as a shipped migration ([#42](https://github.com/axelekwall/app-kit/issues/42), D34); mountable under a path later ([#18](https://github.com/axelekwall/app-kit/issues/18)) | Web Crypto, Hono JSX | Unreleased |
| `/testing` | `temporaryDatabase` (#17); auth test helpers (D34) | Node | 0.3; auth helpers unreleased |
| shadcn registry | Theme tokens, the app shell, empty states | The shadcn CLI | Planned |

Rules inside the package:

- Shared code uses Web APIs. Node APIs only in the Node entry points, `/testing` and the command.
- No native modules in its dependencies.
- Hono, Drizzle, Zod and `vite-plus` are peer dependencies. Hono, Drizzle and Zod are optional
  for an app that does not import the export that needs them (D22). Each app pins the exact
  versions it runs.
- Every export has tests in app-kit's CI, and the built package is installed into a fixture app
  and run on Node before every merge.

### Auth tables

`/auth` ships its tables as SQL migration files, with configurable table names, which each app
copies into its own `migrations/` (#18). A release that changes a table shape says so in its
upgrade notes and ships the migration, and upgrading means copying it in the same pull request.

## The sync command

`app-kit sync` writes the shared agent workflow into a repository. `app-kit check` reports what
it would change and exits non-zero. The check runs from a test, so `vp run verify` fails on
drift. Details are in D3, D4 and D16.

- **Apps:** an app is a directory with an `app-kit.json`, at the repository root or in a
  subdirectory, and a repository may hold several. Sync and check work on the whole repository
  from any directory in it.
- **Blocks:** it replaces the content between the `template:agent-workflow` begin and end
  markers in the root `AGENTS.md` and `CLAUDE.md`. Text outside the markers is the repository's
  own.
- **Files:** at the root, `scripts/pr-reviews.ts`, `.githooks/pre-push`, `.claude/settings.json`
  and one workflow per app calling `worker.yml`; in each app, the managed tests.
- **Variables:** each `app-kit.json` holds the few values that differ: extra permission entries
  and the workflow's inputs.
- **Permissions:** `.claude/settings.json` is a configuration change that needs the owner's
  approval. A release that changes it says so, and merging the bump in the app is the approval.

## Versions and releases

- SemVer, in `0.x` while code is still being extracted. Breaking changes bump the minor version
  until `1.0`.
- Apps pin exact versions, as they pin every other dependency.
- The reusable workflow is referenced at the same tag as the package (D11).
- Releasing: a pull request bumps the version and adds its `CHANGELOG.md` section, with an
  "Upgrade" list of what an app must do. The owner merges it, and a workflow on `main` runs the
  gate and creates the GitHub release `v<version>` with the tarball (D6, D18). Agents never
  create tags or releases.
- Upgrading an app: one pull request bumps the version, runs `pnpm install` and
  `vp run kit:sync`, follows the upgrade notes, and runs `vp run verify:full`.
- Working on app-kit and an app at once: `pnpm link` inside a worktree, after `vp run build`.
  Never commit a link.

## Access

The repository is public and MIT-licensed. It holds no secrets and nothing specific to the
owner's infrastructure. Installs, the reusable workflow and cloud agents work without
credentials.

## Order

The stable, non-code layer was packaged first (phase 0, `0.1.x`). Code moves into the package
once two apps run a copy of it: extracting it first would design its interfaces around one app.

1. **v0.2, the Workers direction** ([plans/v0.2-workers.md](plans/v0.2-workers.md), #16): the
   toolchain, the build step, the shared Vite+ configuration, `worker.yml`, sync for apps in
   subdirectories, and this standard moved into the repository.
2. **The database contract and the migration standard** (#17): `/sqlite` with both adapters.
3. **The first app moves to Workers first**, since its database code is already batch-based.
4. **Then the second app.**
5. **wowget adopts the workflow layer and `/auth` for its admin**, an app-kit Worker in `admin/`
   beside its service (#18).

Each app tracks its own move in its own repository. `/runtime`, `/server` and `/testing` are
extracted along the way, one module at a time, once two apps run the same copy:

1. Move the code and its tests into app-kit, and release.
2. Swap one app's copy for the import, in one pull request with no behaviour change.
3. Swap the other's, the same way, and delete the copies.

A starter app inside app-kit, built only from the package and run by its CI, comes when a fourth
app is planned. `app-kit new` would copy it.

## Considered

- **Copier:** a three-way merge on update, but a Python tool that merges whole files rather than
  marked blocks, leaves conflict markers or `.rej` files to catch, and would run beside a
  separate package for the code.
- **A template repository, or the template as a git remote:** copies once. Later changes are
  merged by hand or through unrelated histories.
- **Submodules:** every worktree and checkout needs an extra update, and the files must live in
  a subdirectory while `AGENTS.md` has to be at the root.
- **Subtree:** vendors a subdirectory well, but cannot own blocks inside root files.
- **File-sync bots:** whole files only, and a token with write access to every app.
- **A monorepo:** at odds with per-app repositories, deploys and one agent per stack.
- **A Claude Code plugin for the workflow:** other agents do not read plugins, and the working
  agreement binds every agent, so the text has to be in `AGENTS.md`.
- **A private registry (GitHub Packages):** it needs a token even to install.
- **npm with provenance:** an account and trusted publishing to set up, for nothing a release
  tarball does not give one owner today. It stays open, since the package name is the same.

## Log

- 2026-10-23: proposed in the owner's infrastructure repository. A shared package over Copier,
  a public repository, values copied in each app.
- 2026-12-01: moved into this repository for the Workers direction (#16): Workers and D1 first,
  a Node image second, pnpm and Vite+ in place of Bun and Biome, a build step, and `worker.yml`
  in place of `image.yml`.
