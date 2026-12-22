# app-kit

The shared base for small personal apps: one owner per instance, a Cloudflare Worker with a D1
database (or a Node image with SQLite), a React SPA, and coding agents doing most of the work.
Each app pins an exact release. Bumping it brings the app the shared code, configuration, CI and
agent workflow.

**Status:** `0.3.1` fixes what the apps' moves to 0.3.0 found
([docs/plans/v0.3.1.md](docs/plans/v0.3.1.md)). `0.3.0` added the database contract: one
Drizzle database over D1 and `node:sqlite`, the migration standard and its checks, and the data
move into D1 ([#17](https://github.com/axelekwall/app-kit/issues/17),
[docs/plans/db-contract.md](docs/plans/db-contract.md)). `0.2.0` moved the agent workflow, the
configuration bases and CI to Workers, pnpm, Node and Vite+
([#16](https://github.com/axelekwall/app-kit/issues/16)). See
[CHANGELOG.md](CHANGELOG.md).

The standard this implements is [docs/app-standard.md](docs/app-standard.md), and the plan for
the package is [docs/plan.md](docs/plan.md).

## What it contains

| Part | Contents | How an app uses it |
|---|---|---|
| `@axelekwall/app-kit/vite-plus` | The `fmt` and `lint` blocks for `vite.config.ts`, and `workerPlugins`, which keeps the Cloudflare Vite plugin out of `vp check`, the tests and the standalone build | `import { fmt, lint, workerPlugins }` |
| `@axelekwall/app-kit/tsconfig.json` | The TypeScript base | `extends` |
| `.github/workflows/worker.yml` | The gate, a deploy dry run, D1 migrations and the deploy on `main`; the optional standalone image | `uses:` at the same tag, written by sync |
| `app-kit sync` / `app-kit check` | Writes the shared blocks of `AGENTS.md` and `CLAUDE.md` and the shared files; reports drift | A package script, and a test in each app |
| `app-kit check-migrations` | Holds the migrations folder to the migration standard: its layout, what a migration may say, a replay with a row in every table, and the history against the base branch | In `verify`, held to the base branch in CI and to the merge-base with `origin/main` locally |
| `app-kit d1-data push <file> <database-id>`, `pull <database-id> <file>` | Moves an app's rows between a standalone file and an empty D1 database through the D1 HTTP API, and checks every table's count | Once, when an app moves to or from D1 |
| `app-kit check-foreign-keys <database-id>` | `PRAGMA foreign_key_check` on a D1 database through `cf`, failing on any broken reference | In `migrate:check`, after `migrate:remote` in CI |
| `@axelekwall/app-kit/sqlite` | The database contract: `AppDatabase`, `constraintViolationOf`, the revision guard, chunking, `D1_LIMITS`, the migration order | `import`, with `drizzle-orm` as the app's own dependency |
| `@axelekwall/app-kit/sqlite/node` | The contract on `node:sqlite`: `nodeDatabase`, `readMigrations`, `applyMigrations` into `d1_migrations`, and `openDatabase`, the standalone build's open lifecycle with `adoptBaseline` | `import`, on Node only |
| `@axelekwall/app-kit/sqlite/d1` | `d1Database`: Drizzle's D1 driver typed as the contract | `import`, in a Worker |
| `@axelekwall/app-kit/sqlite/vitest` | `d1TestMigrations`: the migrations for the Cloudflare Vitest plugin's `applyD1Migrations`, read in Drizzle Kit's layout, refusing an empty list | In `vite.config.ts`, with `@cloudflare/vitest-plugin` |
| `@axelekwall/app-kit/sqlite/testing` | `describeDatabaseContract`, the behaviour suite both targets pass | In an app's tests, on workerd and on Node |
| `@axelekwall/app-kit/server` | The app contract's middleware: `hostCheck`, `frameAncestorsNone`, `bodyLimitOf`, and the order they go in | `import`, with `hono` as the app's own dependency |
| `@axelekwall/app-kit/auth` | The auth module: `createAuth` and `useAuth` for keys, sessions, the app's own scopes and the sign-in and Access pages; `issueKey`, `revokeKey` and the `requireMaster()` guard; `readAuthConfig` for `AUTH` and `MASTER_KEY`. Its tables are `migrations/auth/`, which the app copies into its own migrations | `import`, with `hono` and `drizzle-orm` as the app's own dependencies |
| `@axelekwall/app-kit/testing` | `temporaryDatabase`, a migrated file in a temporary directory, with D1's limits; `authRequest`, `sessionCookieOf` and `errorCode` for tests behind `/auth` | In an app's Node tests |
| `/runtime` | Runtime entry points | Planned: [docs/plan.md](docs/plan.md#the-package) |

`openDatabase` deletes files. After it migrates a file that holds data, it keeps the newest
`copiesKept` pre-migration copies beside it (3 by default) and deletes the older ones. It counts
only the names it writes, `<stem>.before-<migration folder>-<13-digit ms><ext>` for a folder
among the migrations it was given, so an app's own files beside the database are left alone.
Copies taken before a migration the app no longer ships, such as those from before a squash,
are never pruned: the owner deletes them.

**Constraint errors.** Neither adapter translates a driver's error, so each `catch` that handles
a constraint failure passes the error to `constraintViolationOf(error)`, which returns the
violation's kind and target, or null for any other error. `isStaleRevision(violation, column)`
then says whether it was the revision guard. Do not match on the message: Drizzle wraps a single
statement's error ("Failed query: …", with the driver's error as its `cause`) and throws a
batch's error as it is, so a test that matches the text passes for one and fails for the other.
`constraintViolationOf` reads both.

```ts
try {
  await db.batch([…])
} catch (error) {
  const violation = constraintViolationOf(error)
  if (violation === null) throw error
  if (isStaleRevision(violation, lists.revision)) return conflict()
  …
}
```

Code moves in once two apps run a copy of it. Domain code and small values such as `LocalDate`
and `Money` stay in each app.

## Using it in an app

The package ships JavaScript built from its TypeScript, so it runs on Node from an app's
`node_modules`. Each release attaches the built package to its GitHub release (D18):

```jsonc
// package.json
"devDependencies": {
  "@axelekwall/app-kit": "https://github.com/axelekwall/app-kit/releases/download/v<version>/app-kit-<version>.tgz"
}
```

```ts
// vite.config.ts
import { fmt, lint } from "@axelekwall/app-kit/vite-plus"
import { defineConfig } from "vite-plus"

export default defineConfig({ fmt, lint })
```

```yaml
# .github/workflows/ci.yml, written by `app-kit sync` from app-kit.json
jobs:
  ci:
    uses: axelekwall/app-kit/.github/workflows/worker.yml@v<version>
    secrets: inherit
```

The checks then report as `ci / verify`, `ci / image` and `ci / publish`. An app in a
subdirectory gets `.github/workflows/<app>.yml` instead, a workflow named after the app whose
checks carry the same names.

### Adopting the kit

In one pull request, in the app's directory (the repository root, or a subdirectory beside
other projects):

1. Add the dev dependency and a `"kit:sync": "app-kit sync"` script, documented in the
   `AGENTS.md` command block, and run `pnpm install`. The app runs pnpm, Node 26 and Vite+:
   `.node-version`, `packageManager`, `engines.node`, and a `pnpm-workspace.yaml` with the same
   `vite-plus` as app-kit's peer dependency. Its catalog's `vite` is the
   `@voidzero-dev/vite-plus-core` that this `vite-plus` depends on (`pnpm view
   vite-plus@<version> dependencies.vite`), and the two move together (D33).
2. Move app-specific text out of the sections that become shared. Sync replaces everything
   between the markers, so a rule there that only this app has, or a pointer to its own
   decision log, would be lost: put it in the app's own sections above the block, or in a
   section of `CLAUDE.md` after its block.
3. Put the `template:agent-workflow` begin and end markers around the shared sections of the
   root `AGENTS.md` and `CLAUDE.md`, as app-kit's own files have them. Text outside them stays
   the repository's. An app in a subdirectory keeps its command block in an `AGENTS.md` in its
   directory, with a `CLAUDE.md` beside it holding `@AGENTS.md`.
4. Add `app-kit.json` in the app's directory: `permissions.allow` for entries beyond the shared
   list, and `ci` with at least `app`. The workflow runs `verify:full`, `deploy:check`,
   `migrate:remote` and `deploy:prebuilt` ([docs/app-standard.md](docs/app-standard.md#build-and-ci));
   `"deploy": false` runs only the gate, and `deploy:check` when the app has it. `"image": true` adds the standalone image jobs.
   `"variables"` passes values the app's `cloudflare.config.ts` reads, such as
   `{ "DATABASE_ID": "${{ vars.DATABASE_ID }}" }`. Remove or rename the app's previous CI
   workflow before syncing: sync refuses to overwrite a workflow it did not write at its own
   path, and one at another path would run beside it. Run `vp run kit:sync` after every change to
   `ci`: the workflow holds the values, so `"deploy": true` deploys nothing, and `false` goes on
   deploying, until then.
   A branch protection rule that requires an old check name needs the owner to change it, and a
   path-filtered workflow cannot be a required check.
5. `fmt` and `lint` from `@axelekwall/app-kit/vite-plus` in `vite.config.ts`, and `"extends":
   "@axelekwall/app-kit/tsconfig.json"` in `tsconfig.json`, keeping only what the app adds. The
   base asks for code changes in most apps:
   - `exactOptionalPropertyTypes`: an optional property no longer takes `undefined`. Leave the
     property out, or add `| undefined` to its type.
   - `erasableSyntaxOnly`: no parameter properties, enums or namespaces with code. Declare the
     field and assign it in the constructor.
   - `verbatimModuleSyntax`: `import type` for what is only a type.
   - The base's `lib` has the DOM, for an SPA. A Worker's `tsconfig.json` sets its own, such as
     `"lib": ["ES2024"]`, with `@cloudflare/workers-types` in `types`.
   - Node runs TypeScript files as they are, so a file it runs directly imports with the
     extension, `"./store.ts"`, and JSON with `with { type: "json" }`. The base allows both and
     does not check for them.
6. The repository secret `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` when the token reaches
   more than one account, and the variables `ci.variables` names. The owner sets them.
7. With a `github-actions` entry in `.github/dependabot.yml`, ignore `axelekwall/app-kit*`
   there, and `@axelekwall/app-kit` in the npm entry. Sync writes the reusable workflow's tag
   from the installed package, so a Dependabot bump of the workflow or of the dependency alone
   fails the drift test. Ignore `vite-plus` in the npm entry too: in wowget#109 Dependabot did not
   move the catalog's `vite` core with it, and a bump of `vite-plus` alone fails the workerd tests
   (D33).
8. `vp run kit:sync`, then `vp run verify:full`. Review the diff: the sync replaces the blocks
   and managed files whole.

### Upgrading

In one pull request:

1. Bump the version in the dependency's URL, in every app in the repository: they share the
   root files, so they move together.
2. Run `pnpm install` and `vp run kit:sync`, which moves the workflow's tag too.
3. Follow the release's upgrade notes in `CHANGELOG.md`.
4. Run `vp run verify:full`.

## Rules

- pnpm, Node and Vite+. No native modules in the package's dependencies: Workers cannot load
  them.
- TypeScript source, built to JavaScript by `vp pack`. Shared code uses Web APIs; Node APIs stay
  in the Node entry points, `/testing` and the `app-kit` command.
- Versions are SemVer. Releases, their tags and their tarballs are created by CI when a version
  bump is merged, never by hand.

## Licence

[MIT](LICENSE).
