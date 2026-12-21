# App standard

The standard for small personal apps: what they are built with, the contract every app follows,
and how auth works. `@axelekwall/app-kit` implements it and carries it to each app
([plan.md](plan.md)). The decisions behind it are in [decisions.md](decisions.md).

Coding agents have made it cheap to build software for one person's niche needs. The standard
exists so that each new app starts from the same decisions instead of making them again. Anyone
it is shared with should be able to run an app without reading its code.

## Principles

- **One owner per instance.** An app has no users and no accounts. More people means more keys,
  or more instances.
- **One application, one database.** The app serves the UI and the API: one Cloudflare Worker
  with one D1 database, or, as the second target, one Node process with a local SQLite file.
- **Portable boundaries.** Runtime and database integration stay separate from application
  logic. The shared code uses Web APIs, so the same handlers run on Workers and on Node.
- **Safe by default.** Auth is on everywhere except the local dev server.
- **Agent-friendly.** One-command setup, one-command checks, a short `AGENTS.md`, and errors
  that name the file and the next step.

## Targets

| Target | Runs on | Database | Role |
|---|---|---|---|
| Workers | Cloudflare Workers, Static Assets for the SPA | D1 | Primary. Deployed by CI on every merge to `main` |
| Standalone | A Node image (`node:sqlite`) | A SQLite file in `DATA_DIR` | Second. For hosts without Workers; opt-in in CI |

Both targets run the same Hono app, the same SQL and the same migration files. The runtime
entry points differ (`/runtime` has one for each), and so do configuration, migration timing
and backups ([App contract](#app-contract)). Bun is not a target: it cannot run on Workers.

## Stack

| Concern | Choice | Why |
|---|---|---|
| Runtime | Cloudflare Workers; Node 26 for the standalone image and the toolchain | Workers is where the apps run; Node runs the same Web-API code |
| Language | TypeScript | One language from database to UI |
| HTTP | Hono | Runs on Workers and Node. Typed client (`hc`). JSX for the auth pages |
| Database | D1, and `node:sqlite` for the standalone target, through Drizzle 1.0 | One SQL dialect for both. The contract is [#17](https://github.com/axelekwall/app-kit/issues/17) |
| Validation | Zod, at untrusted boundaries only | Request input and stored configuration |
| UI | A React SPA built by Vite: TanStack Router, Query and Form, shadcn/ui and Tailwind | [UI](#ui) |
| Toolchain | pnpm, Vite+ (`vp check` for Oxfmt, Oxlint and types; `vp test` for Vitest) | One tool for format, lint, types, tests and builds |
| Cloudflare | The `cf` CLI, `@cloudflare/vite-plugin`, `@cloudflare/vitest-plugin` | Dev, build, deploy and tests in workerd |
| Tests | Vitest; runtime and database tests in workerd through the Vitest integration | The tests run where the code runs |

Release candidates are accepted where they are the current line (`cf` 1.0, the Vite plugin 2.0,
Drizzle 1.0). Every dependency is pinned to an exact version. Native modules are not allowed in
an app's runtime dependencies: Workers cannot load them.

## App contract

Every app follows the same HTTP and auth behaviour on both targets.

| Setting | Workers | Standalone | Meaning |
|---|---|---|---|
| `PUBLIC_URL` | A var in `cloudflare.config.ts` | Environment, default `http://127.0.0.1:<PORT>` | The app's external URL, for the Host check, cookies and the CSRF origin |
| `MASTER_KEY` | A Worker secret | Environment | Required unless `AUTH=none` |
| `AUTH` | `none` only under `cf dev` | `none` only when `HOST` is a loopback address | `keys` (the default) or `none` |
| `PORT` | — | `3000` | Port to listen on |
| `HOST` | — | `127.0.0.1`; `0.0.0.0` in the image | Address to bind |
| `DATA_DIR` | — | `.data/`; `/data` in the image | All writable state |

- **Host check:** requests whose `Host` does not match `PUBLIC_URL` (or loopback, locally) get
  403. This closes DNS rebinding, and on Workers it keeps a `workers.dev` or preview URL from
  serving the app: apps turn both off and serve only their custom domain.
- **Domain:** each app is a Workers Custom Domain named after the app, one subdomain per app on
  the owner's zone: `<app>.example.com`. A second Worker that belongs to an app goes one level
  below it (`admin.<app>.example.com`). `PUBLIC_URL` is that origin.
- **Health:** `GET /healthz` answers 200 once the database is reachable and, on the standalone
  target, migrated.
- **Logs:** one line per request, plus startup facts on the standalone target. On Workers they
  go to Workers Logs (`observability` on).
- **Bad configuration:** the app refuses to start, or on Workers refuses every request, and
  says which setting is wrong and what it expected. A bad value is not reported as a crash.
- **Standalone only:**
  - **State:** `DATA_DIR` holds the database, its WAL files and the pre-migration copies.
    Nothing else is written, so the image runs with a read-only root filesystem.
  - **Shutdown:** SIGTERM stops accepting requests, finishes the ones in flight, and closes the
    database.

## Database

The contract and the migration standard are [#17](https://github.com/axelekwall/app-kit/issues/17).
Until it lands, these points from it are settled:

- **Async operations only, and no interactive transactions.** Atomic writes go through a batch
  (`db.batch()` on D1; the same statements in one transaction on `node:sqlite`). Concurrent
  changes are guarded by constraints and conditional statements, not by reading and branching
  inside an open transaction.
- **One migration history for both targets.** Plain SQL files in
  `migrations/<timestamp>_<name>/migration.sql`, forward-only, held to the migration standard by
  `app-kit check-migrations` in `verify` (against the pull request's base in CI, and against
  the merge-base with `origin/main` in a local checkout). On Workers, CI
  applies them with `cf d1 migrations apply` and checks the references they left before the
  deploy ([Build and CI](#build-and-ci)); the standalone target applies them at startup, after a copy of
  the file. Because CI migrates before it deploys (#16), the Worker still running meets the new
  schema until the deploy finishes.
- **A baseline per app.** Before an app's first D1 deploy, its existing migrations are squashed
  into one baseline, and existing data is imported separately.
- **Backups:** on Workers, D1 Time Travel. On the standalone target, the pre-migration copies,
  plus whatever the host snapshots.
- **The same behavioural tests run against both adapters**, D1's in workerd.

### Squashing into a baseline

From a history of Drizzle Kit 0.x's flat files to one baseline in Kit 1.0's layout, in one pull
request. It is for databases that Drizzle's own migrator tracked. One that already has a
`d1_migrations` table, on either target, cannot be squashed this way: a file is refused as
`newer-schema`, and on D1 the baseline would run against the existing tables.

1. Release the last version on the old migrations, and run it against every database. A file is
   adopted only when it holds the baseline's schema, so one that missed a migration is refused.
2. Move `drizzle-orm` to app-kit's peer version, and `drizzle-kit` to the same one. In
   `drizzle.config.ts`, point `schema` at one index file that exports every table
   (`"./src/db/index.ts"`). A glob over a folder with an `index.ts` reads each table twice, and
   Kit 1.0.0-rc.6 stops with "table name is a duplicate".
3. Delete everything in the migrations folder: the `*.sql` files and `meta/`.
4. Run `drizzle-kit generate --name baseline`, which writes
   `migrations/<timestamp>_baseline/migration.sql` and its `snapshot.json`.
5. Read the SQL and add what the Drizzle schema does not hold: triggers, virtual tables, and rows
   the old migrations inserted. Write `NOT NULL` on text primary keys, which Kit leaves off;
   adopting a file whose old keys lack it succeeds, with a warning.
6. Run `APP_KIT_MIGRATIONS_SQUASH=1 vp run verify`. Put the label `squash-migrations` on the pull
   request before the push that CI should pass: adding the label starts no run.
7. Standalone: remove the call to Drizzle's migrator, so that `openDatabase` alone migrates. It
   adopts each existing file at its next start, after a copy.

An app that moves to D1 goes on from there, with writes stopped until the last step:

1. With `INSERT` triggers in the schema, drop them in a migration of its own, after the squash,
   and start the app once so that the file has it. On D1 they would run for every imported row,
   and `d1-data push` only checks the file's.
2. Stop the standalone app. Give a key to every row whose primary key is NULL: an adopted file can
   hold one, and D1 refuses it under the baseline's `NOT NULL`. Create the D1 database and deploy
   the Worker, which applies the migrations, where no traffic reaches it yet.
3. Delete the rows the baseline inserted on D1: `d1-data push` refuses a database with rows.
4. Run `app-kit d1-data push <file> <database-id>`, with `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` set. It checks the count of every table it moves. **It does not move
   virtual tables**, such as an FTS5 index, and says nothing about them.
5. In the next migration, drop each virtual table and create it again, since the baseline's rows
   may have reached it through a trigger, fill it from the ordinary ones, then create the triggers
   again. Text stored only in a virtual table has to be copied to an ordinary one before the push.
   Search a filled table on D1 with `MATCH`, then send the traffic to the Worker.

## Auth

The model is one owner with many credentials. There is no user management, only keys that can
each be named and revoked.

`/auth` can also be one part of a larger Worker, mounted under a path prefix such as `/admin`
beside other routes and auth systems, with its tables and cookies renamed by configuration and
its tables shipped as SQL migration files
([#18](https://github.com/axelekwall/app-kit/issues/18)). The routes, cookie and table names
below are the defaults for an app that `/auth` serves at the root; under a prefix, sign-in,
sign-out and the Access page move under it and #18 decides the names.

### Master key

- `MASTER_KEY` must be at least 32 characters. Generate it with `openssl rand -base64 32` and
  keep it in a password manager. On Workers it is a secret, never a var: with `cf` 1.0 rc,
  `cf workers secrets update MASTER_KEY --worker <app> --type secret_text --text "…"`, with the
  value read from the password manager rather than typed, or a `cf deploy --secrets-file`.
- It does two things: sign in, and manage keys. It is not meant for everyday API use.
- There is exactly one. Rotating it invalidates every issued key and every session. To rotate:
  set the new key, deploy, sign in with it, and issue new keys.

### Issued keys

- A key is `<app>_` followed by 32 random bytes in base64url. The prefix helps secret scanners
  find leaked keys.
- Each key has a name ("phone", "laptop", "claude-code"), a scope, an optional expiry and a
  last-used time.
- There is one kind of key. The same key can sign in a browser or be sent as
  `Authorization: Bearer` from a script or MCP client.
- **Scopes:** a scope is a rule over methods and routes, checked in one place.
  - `read` allows safe methods only (`GET`, `HEAD`), and `POST /mcp`, where the MCP server
    lists and runs only the read tools for it.
  - `write` allows everything except key management.
  - Managing keys always needs a session opened with the master key.
  - An app can add scopes of its own, such as a `peer` scope allowing only `GET /peer/v1/*` for
    another instance. They are a table of rules the app passes to `createAuth` as data: each
    scope is a list of rules, and a rule is a set of methods and a path, exact or ending in
    `/*` (which also matches the path without it). No regular expressions; a rule that names
    `GET` also allows `HEAD`. Scope names are a typed union. Paths needing credentials are
    `/api`, `/mcp` and the prefixes the app passes as `protect`, and every rule lies inside
    them, so removing a scope never makes a path public. The table is checked at setup: no name
    of the module's own (`read`, `write`, `master`) and no rule reaching `/login`, `/logout` or
    `/access`. App scopes are Bearer-only and cannot open a session; the Access page offers them
    when a key is created, shows such a key without a sign-in link, and marks a key `disabled`
    once its scope is gone.
- **Creating a key:** the app shows it once, as text, as a sign-in link
  (`<PUBLIC_URL>/login#key=…`) and as a QR code. The key is in the URL fragment, so it never
  reaches a server log. The sign-in page posts it and then removes it from the address bar.
- **Revoking a key** ends every session the key opened.
- **From the app's own code:** `issueKey` and `revokeKey` do what the Access page does, for an
  app route that manages keys. Such a route sits behind `requireMaster()`, which lets through
  only a session opened with the master key. There is no HTTP endpoint for creating keys
  beyond the Access page. Key routes use unsafe methods (`POST`, `DELETE`), which the CSRF
  check covers.
- **In handlers:** `c.var.principal` is who the request is from: the key's id, name and scope,
  or the master key, and the session when there is one. Its scope is checked only on protected
  paths; on a public path it is who sent the request, nothing more.
- **Last used** is written at most once a minute per key, and a key used within that minute
  costs no write at all.

### Storage and rotation

The app derives separate HMAC keys from the master key with HKDF, one per purpose:
`access-keys`, `sessions` and `fingerprint`. All of it is Web Crypto, so it runs on both targets.

- **Issued keys** are stored as `HMAC(k_access, key)`, plus a short display prefix.
- **Session ids** are stored as `HMAC(k_sessions, id)`.
- **Rotation needs no extra code.** After the master key changes, no stored hash matches, so
  every key and session stops working.
- **The master key acts as a pepper.** A copied database or backup holds hashes that cannot be
  checked against guesses without the master key.
- **Each row records the master fingerprint it was created under.** Rows from an earlier master
  key show as inactive on the Access page, with a "Delete inactive" action. Nothing is purged
  automatically, so a typo in the deployed key can be fixed without losing anything.

All credentials are long and random, so there is no lockout to build. A Workers rate-limit
binding on the sign-in endpoint is allowed as an extra.

### Sessions

- Signing in with any key creates a session row and sets an `__Host-session` cookie: HttpOnly,
  Secure, SameSite=Lax, 90 days, extended on use.
- A session records the key that opened it (or the master), the user agent, and when it was
  created and last seen. Signing out deletes the row.
- There is no `SESSION_SECRET` and no stateless signed cookie, so any session can be ended on its
  own.
- **CSRF:** cookie-authenticated unsafe requests must carry a matching `Origin` (Hono's `csrf()`).
  Bearer requests are exempt.
- **Locally:** with `AUTH=none` under `cf dev` or on loopback, cookies cannot be `Secure` over
  plain HTTP, so the auth module is off. On Workers the app's Worker entry says whether it runs
  under `cf dev`, with Vite's build-time constants
  (`import.meta.env.DEV && import.meta.env.MODE === "development"`), and passes that to
  `readAuthConfig`; a deployed build has them replaced with false.
- **Framing:** every response carries `Content-Security-Policy: frame-ancestors 'none'`.
- **Body limit:** the sign-in and other auth form endpoints accept only small bodies (a few KiB)
  and answer 413 beyond that.

### Pages

The sign-in and Access pages are server-rendered with Hono JSX and a small stylesheet, so the
auth module depends on no frontend framework. The SPA only checks whether it is signed in and
redirects to sign-in when it is not.

- **Sign-in page:** one field for a key, plus handling for the `#key=` link.
- **Access page** (master sessions only): keys (name, prefix, scope, created, last used,
  expires, status), with create, revoke and "delete inactive"; and the open sessions, each of
  which can be ended.

### Tables

```
access_keys(id, name, prefix, hash, scope, master_fingerprint,
            created_at, last_used_at, expires_at, revoked_at)
sessions(id, id_hash, key_id | null, master_fingerprint, user_agent,
         created_at, last_seen_at, expires_at)
```

Every table's primary key is a UUIDv7 `id`. `sessions.id_hash` is unique and is what a cookie is
looked up by; the `id` is what the Access page and its "end session" action refer to. The
package ships them as `migrations/auth/`, which the app copies into its own migrations.
`access_keys.scope` is checked for length only, since the app's scopes are its own.

### MCP clients

An app that offers MCP serves it at `/mcp` over streamable HTTP, statelessly, in the same Worker
or process. It is a second adapter over the application layer, beside the HTTP API, not a wrapper
around it. The key's scope decides which tools are listed. Local MCP clients send a static Bearer
header, which works with an issued key. OAuth can be added later without changing the model: an
authorize page would check the session cookie and mint a scoped key.

## UI

The shape is server-rendered auth pages plus a React SPA per app.

- **Build:** Vite with `@vitejs/plugin-react`, `@tailwindcss/vite` and the Cloudflare plugin. On
  Workers the SPA is served from Static Assets with
  `not_found_handling: "single-page-application"`; the standalone image serves the same files
  through `/runtime`. The base path is configurable, so an SPA can live under a prefix such as
  `/admin`.
- **Server routes:** the Worker owns `/login`, `/access`, `/api/*`, `/mcp` and `/healthz`.
- **Routing and data:** TanStack Router with code-based routes, TanStack Query over Hono's typed
  client (`hc`), and TanStack Form. Data is reached only through the app's API, the same API
  that issued keys, MCP and CLIs use.
- **Shared UI:** app-kit ships its shadcn base as a custom shadcn registry, not as a component
  package: the theme tokens and shared pieces such as the app shell and empty states. Apps keep
  their own copies, as shadcn intends, and install from the registry with the shadcn CLI.
- **Public pages** that need crawlers or link previews render React on the server in the
  Worker, prerendered at build time where the content is fixed, with small hydrated components
  where they need interaction. app-kit gains a helper only if a second app needs them.
- **Open: who serves the SPA files.** Static Assets serves files without running the Worker, so
  the bundle bypasses the Host check and auth. Either the app shell is public (it holds no data;
  every app must then be checked for data built into its bundle), or `run_worker_first` sends
  every asset request through the Worker, at one invocation per file. The lean is a public shell,
  after that check. With `run_worker_first`, middleware that adds headers copies the response
  first, `new Response(response.body, response)`: the headers of one from the assets binding
  cannot be changed. `frameAncestorsNone` does this itself.

## Project layout

A starting point. Stricter layering (domain, application, persistence) can be added when an app's
logic grows.

```
src/
  server/          the Hono app, composition root, Host check
  runtime/         the Worker entry point; the Node entry point for the standalone target
  auth/            keys, sessions, middleware, sign-in and Access pages
  db/              schema, queries and the persistence contract
  web/             React SPA: index.html, routes, screens, API client
migrations/        SQL migrations (#17)
tests/
cloudflare.config.ts
vite.config.ts     fmt and lint from @axelekwall/app-kit/vite-plus
Dockerfile         the standalone image, where the app has one
AGENTS.md
app-kit.json       the values app-kit sync needs, such as the app name
.node-version
pnpm-workspace.yaml
```

An app can live in a subdirectory of a repository that holds other projects. Its
`app-kit.json`, configuration and scripts sit in that directory; the agent workflow stays at the
repository root (D16).

## Development

- **Commands:** `vp run setup` (idempotent), `vp run dev` (`cf dev`), `vp run verify` (`vp check`
  and the tests) and `vp run verify:full` (plus the build, which is what CI runs).
- **Commands in `AGENTS.md`:** the full command list lives in `AGENTS.md`, and a test keeps it in
  step with `package.json`.
- **Pinned toolchain:** Node in `.node-version`, `engines` and `mise.toml` where there is one;
  pnpm in `packageManager`. A test keeps them equal.
- **Local data:** `cf dev` keeps local D1 state in `.cloudflare/`, inside the worktree, so
  parallel worktrees never share a database. The standalone target uses a gitignored `.data/`.
- **Dev ports:** the port is derived from the worktree path, and the URL is written to
  `.data/dev-url`.
- **No secrets to get started:** `vp run dev` runs with `AUTH=none`.
- **Test data:** tests never open a database at a default path. They use typed factories and
  temporary databases, D1's from the Vitest integration.
- **A Worker's entry module exports only its handler, functions and classes** (Durable Objects,
  Workflows). workerd reads every named export as an entry point and does not start when one is
  a string, a number, `null` or `undefined`. Keep constants in another module. A test that
  imports the handler passes all the same, and so do `vp run dev` and the deploy's dry run.
  After adding an export to the entry, run `vp run build`, then `vp preview`, and request a page:
  preview fails to start with "Incorrect type for map entry".
- **A request built in a test has no `Host` header:** `new Request(url)` does not set one in
  workerd, and the Host check answers 403. Set `host` in its headers, or build it with
  `authRequest` from `@axelekwall/app-kit/testing`.
- **Test values for secrets:** `@cloudflare/vitest-plugin` warns "Missing required secrets" on
  every run for a secret the Worker declares and the tests do not set. Set it in the plugin's
  options, where it wins over a developer's `.dev.vars` and never reaches the dev server:

  ```ts
  cloudflareTest({
    config: true,
    miniflare: { bindings: { MASTER_KEY: "a-test-key-of-at-least-32-characters" } },
  })
  ```
- **Drizzle Kit in a worktree inside the repository** fails with "File
  '@axelekwall/app-kit/tsconfig.json' not found" while the outer checkout has no installed
  dependencies: Kit also reads the outer checkout's `tsconfig.json`, whose `extends` resolves
  there. Run `vp run setup` in the outer checkout, or put the worktree beside it.

## Build and CI

CI runs on GitHub Actions. Each app's workflow, written by `app-kit sync`, calls the reusable
`axelekwall/app-kit/.github/workflows/worker.yml` at the package's tag (D15). Its steps are the
app's scripts:

| Script | Runs | When |
|---|---|---|
| `verify:full` | `vp check`, the tests and the build | Every run |
| `deploy:check` | `cf deploy --prebuilt --dry-run` on that build. It needs no credentials | Every run, deploys on or off; required with deploys on |
| `migrate:remote` | `cf d1 migrations apply <database-id> --dir migrations --pattern 'migrations/*/migration.sql'` ([Database](#database)) | Pushes to `main` |
| `migrate:check` | `app-kit check-foreign-keys <database-id>`, the same database: fails on a broken reference the migrations left | Pushes to `main`, after the migrations |
| `deploy:prebuilt` | `cf deploy --prebuilt` of the checked build | Pushes to `main`, after the migrations |

- **The database's id, not its name.** `cf` 1.0.0-rc.6 accepts only a D1 database's id
  (`cf d1 list`) in `cf d1 migrations apply` and `cf d1 query`; a database or binding name is
  refused. The id is a repository variable, passed through `app-kit.json`'s `ci.variables`
  (`"variables": { "DATABASE_ID": "${{ vars.DATABASE_ID }}" }`), and the scripts read it from
  the environment, failing when it is unset:
  `"migrate:check": "app-kit check-foreign-keys \"${DATABASE_ID:?set DATABASE_ID to the D1 database id}\""`.
- **The Cloudflare Vite plugin through `workerPlugins`.** The plugin empties
  `.cloudflare/output` whenever a config resolves as a build, and `vp check`, `vp lint`,
  `vp fmt` and editor tooling load `vite.config.ts` that way. An app adds it as
  `workerPlugins(env, () => [cloudflare()])` from `@axelekwall/app-kit/vite-plus`, which
  wraps it in Vite+'s `lazyPlugins`: the plugin runs for `vp dev`, `cf dev`, `vp build`,
  `cf build` and `vp preview`, in any mode but `test` (Vitest) and `standalone` (the Node
  build), and never for those loads. Otherwise a check after the build deletes what
  `deploy:check` and `deploy:prebuilt` read.
- **`deploy:check` before any setup.** The dry run needs no token and no account, so an app
  holding deploys off still has its Worker build checked on every pull request.
- **Secrets:** `CLOUDFLARE_API_TOKEN` (migrations and deploys), and `CLOUDFLARE_ACCOUNT_ID` when
  the token reaches more than one account, as repository secrets. Values the app's `cloudflare.config.ts` reads, such as a database id or a
  domain, come from repository variables through `app-kit.json`'s `ci.variables`.
- **The standalone image** is opt-in (`ci.image`): the app's Dockerfile, built for amd64 and
  smoke-tested on every run, then built for arm64 and pushed to `ghcr.io/<owner>/<app>` on
  `main`, tagged `main-<shortsha>-<unix-ts>`. The smoke test always checks health, the Host
  check and a zero exit code after SIGTERM. Two parts need settings in `app-kit.json`, and are
  skipped without them:
  - sign-in: `ci.smokeApiPath`, an API path that answers 401 without a session and 200 with one;
  - the shutdown log: `ci.smokeStopLog`, a line the app logs when it shuts down cleanly.
  An app that enables the image sets both.
- **Not Workers Builds:** its configuration lives in the dashboard, it runs one build and one
  deploy command, and agents read GitHub's logs with `gh run view --log`.
- **Previews** can come later as a `cf previews deploy` step, once preview isolation for D1 is
  checked.

## Delivery

One package, `@axelekwall/app-kit`, carries the standard to every app ([plan.md](plan.md)). Each
app pins an exact release's tarball and upgrades by bumping it.

- **Code:** the database adapters, runtime entry points, server middleware, auth and test
  helpers, imported from the package's subpaths. A module moves into the package once a second
  app runs a copy of it. Auth is the exception: the most security-sensitive module is fixed in
  one place.
- **Configuration:** `@axelekwall/app-kit/vite-plus` for `fmt` and `lint`, and
  `@axelekwall/app-kit/tsconfig.json` for `extends`.
- **CI:** the reusable workflow, at the package's tag.
- **Agent workflow:** `app-kit sync` writes the shared blocks of `AGENTS.md` and `CLAUDE.md` and
  the shared files. A test in each app fails when they drift.
- **Stays in each app:** domain and application code, including small values such as
  `LocalDate` and `Money`; the schema and migrations; product documents.

## Rejected

- **Bun:** it cannot run on Workers. It was the first runtime, with a compiled binary per app.
- **TanStack Start and React Router framework mode:** they would own the Worker's request
  handling, their loaders and server functions tend to duplicate the API that MCP and CLIs need,
  and the Node target would need its own adapter. TanStack Router keeps Start open as a later
  step.
- **SvelteKit:** a rewrite of the UIs, giving up shadcn and React.
- **Next.js:** it runs on Workers only through an adapter.
- **Server-rendering everything in Hono JSX:** too limited for interactive apps.
- **Workers Builds for CI:** see [Build and CI](#build-and-ci).
- **Password plus API key plus `SESSION_SECRET`:** a plaintext password, a shared key that cannot
  be revoked per client, and three secrets.
- **Two master keys for rotation:** zero-downtime rotation does not matter for one owner, and
  rotation is meant to invalidate everything.
- **Automatic purge on master-key change:** a typo in the secret would wipe every key.
- **Identity headers from a network proxy as auth:** anything that can reach the app can set
  them. Keys work the same everywhere.
- **Multi-user:** sharing means issuing a key, and multi-tenant means more instances.
- **Elysia:** Bun-only.
- **Astro for app UIs:** it is built for content sites. It remains a choice for a content site
  next to an app.
- **Copier, or a template repository, for delivery:** see [plan.md](plan.md#considered).

## Open

- Who serves the SPA files ([UI](#ui)).
- How much layering the standard starts with.
- Sharing between instances: an instance holds a `peer` key from another and reads a versioned
  peer API. Storing those keys needs one more HKDF purpose (`peer-secrets`) to encrypt them.
