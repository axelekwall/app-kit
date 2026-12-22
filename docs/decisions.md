# Decisions

One entry per contested choice: what was picked and why. Agents add entries with status
`accepted-by-default` and the next free number. The owner's choices are `accepted`.

## D1 — A public package, delivered by tag

**Date:** 2026-10-23 · **Status:** accepted · Amended by D18: delivered as a release tarball

- **A package, not a project template.** One versioned package carries the shared code,
  configuration, CI workflow and agent workflow to every app. Copier and a template repository
  copy files once and leave later changes to a merge in each app. The comparison is in the
  homelab plan's "Considered" section.
- **Name:** `axelekwall/app-kit`, package `@axelekwall/app-kit`.
- **Public, MIT-licensed.** Installs, the reusable workflow and cloud agents need no
  credentials. A private repository would have needed a deploy key and a secret in every app.
- **A git dependency pinned to an exact tag**, with no registry.
- **Small values stay in each app.** `LocalDate`, `Money`, `Result` and `uuidv7` are copied
  rather than exported, so the apps' domain layers keep importing only their own modules.

## D2 — Configuration bases resolve by package name, from `*.base.json` files

**Date:** 2026-10-23 · **Status:** accepted-by-default

- **By package name.** An app writes `"extends": ["@axelekwall/app-kit/biome.json"]` in
  `biome.json` and `"extends": "@axelekwall/app-kit/tsconfig.json"` in `tsconfig.json`. Biome
  2.5.12 and TypeScript 7.0.2 both resolve these through the exports map, so no path into
  `node_modules` is needed. `tests/config-bases.test.ts` installs the package into a consumer
  and holds this.
- **The files are `config/biome.base.json` and `config/tsconfig.base.json`.** Biome treats any
  `biome.json` under the project as a nested root configuration and refuses two roots, so the
  base cannot be named `biome.json` inside app-kit. The export names stay `./biome.json` and
  `./tsconfig.json`.
- **A base holds what both apps' files share.** Layer fences, `files.includes`, `paths`,
  `include`, `jsx` and Tailwind parsing stay in each app: they name the app's directories or
  depend on its frontend. `resolveJsonModule`, which only the first app sets, is in the base; it
  only allows more.
- **Bun does not follow it** (found adopting `v0.1.1`, 2026-10-27). Bun's bundler and runtime
  read a relative `extends` but ignore one given by package name: on Bun 1.4.4 a base's
  `jsxImportSource` applies through a relative path and not through a package-name path. So
  the base never takes an option Bun reads, and the ones the apps set (`jsx`,
  `jsxImportSource`, `paths`) stay in each app's own `tsconfig.json`. `tsc` would accept them
  in the base while Bun's bundle silently changed.
- **`verify:full` stays equal to `verify`.** The consumer test needs one offline-cacheable
  `bun install` and takes about a second, so it runs in `bun test`.

## D3 — app-kit's own files are the canonical shared content

**Date:** 2026-10-23 · **Status:** accepted-by-default

- **No template copies.** The shared blocks are the `template:agent-workflow` blocks in
  app-kit's own `AGENTS.md` and `CLAUDE.md`, and each managed file is app-kit's own file at the
  same path. `app-kit sync` copies them from the installed package. A separate `workflow/`
  directory would have held a second copy of every file inside app-kit, and `bun test` would
  have run the template copies of the two managed tests. Only files that differ per app
  (`.claude/settings.json` with an app's extra entries, and the app's `ci.yml`) are generated.
- **The managed files:** `scripts/pr-reviews.ts`, `.githooks/pre-push`, `.claude/settings.json`,
  `tests/bun-version.test.ts` and `tests/agents-commands.test.ts`, which both apps already
  carry, the drift test, and the app's `ci.yml`. Each says it is managed, where its format
  allows a comment.
- **The blocks take no variables.** Their app-specific wording was rewritten instead: the review
  step names "the rules above" rather than the first app's persistence and layering rules; the
  dev-server bullet applies "where the repository has one"; and the guard paragraph says the
  owner protects `main` where the forge allows it and the agreement holds where it does not,
  without a decision number. The apps are private repositories on a plan with no branch
  protection, and each records that in its own log (the first app's D21, the second app's D11).

## D4 — `app-kit sync`: whole managed files, one block per file, `app-kit.json` required

**Date:** 2026-10-23 · **Status:** accepted-by-default

- **The block** runs from the start of the HTML comment holding `template:agent-workflow begin`
  to the end of the `template:agent-workflow end` comment, so the marker comment's own text is
  shared too. A file with no block, two blocks or the markers reversed is refused, naming the
  file. Every refusal comes before anything is written.
- **Managed files are replaced whole.** `.githooks/pre-push` is also made executable, and
  `check` reports a hook that is not. `.claude/settings.json` is the package's list with the
  app's `permissions.allow` from `app-kit.json` appended, each entry once.
- **`app-kit.json` is required**, with `{}` for the defaults, so adopting the kit is explicit.
  Unknown keys are refused, so a misspelt key is not silently ignored. It holds only
  `permissions` until the reusable workflow adds its values.
- **The drift test imports `@axelekwall/app-kit/sync`.** `tests/app-kit.test.ts` is the same
  file in every app and in app-kit, where the import resolves through the package's own name;
  Bun and TypeScript both support that. Running the check in-process keeps a failure in the
  test output rather than in a subprocess's.
- **The command runs on Bun as TypeScript** (`bin` points at `src/cli/main.ts` with a Bun
  shebang). An app calls it from its `kit:sync` script.

## D5 — The reusable workflow takes the smoke test's app-specific values as inputs

**Date:** 2026-10-23 · **Status:** accepted-by-default

- **`image.yml` is the first app's `ci.yml` with its names made inputs:** `app` (the binary, the
  image and the container), `image` (whether the image jobs run), `time-zone`, and two smoke
  values that are the first app's rather than the template's: `smoke-api-path`, an API path that
  answers 401 without a session and 200 with one, and `smoke-stop-log`, the line logged on a
  clean shutdown. Empty skips the probe, so the template's own checks (health, the Host check,
  exit code 0 on SIGTERM) always run. The image goes to `ghcr.io/<owner>/<app>`.
- **The app's `ci.yml` is generated** from the `ci` values in `app-kit.json` and calls
  `image.yml` at `v<package version>`, so bumping the package and syncing moves both. It always
  grants `packages: write`: GitHub refuses to start a caller that grants less than a called job
  asks for, even when that job is skipped (`startup_failure`). Without `ci` values the file is
  not managed, which is how app-kit leaves its own `ci.yml` alone.
- **app-kit's own `ci.yml` keeps a direct `verify` job** and adds a job that calls `image.yml`
  from the same commit with the image jobs off. A job inside a called workflow reports as
  `<caller job> / verify`, which the required `verify` check would not match. Requiring
  `image-workflow / verify` instead would drop the duplicate run; that is a branch protection
  change for the owner.
- **The image jobs are first exercised in the first app's adoption pull request**, where the smoke
  test runs on the pull request before anything is published.

## D6 — Releases are tagged by a workflow on the merged bump

**Date:** 2026-10-23 · **Status:** accepted-by-default · Amended by D18: a GitHub release with
the tarball

- **`.github/workflows/release.yml`** runs on pushes to `main` that touch `package.json`. When
  the version is not `0.0.0` and `v<version>` does not exist, it tags the pushed commit with a
  lightweight tag. The tag is the release; there is no GitHub release object or registry.
- **A version needs its `## <version>` section in `CHANGELOG.md`.** The workflow refuses to
  tag without it, and `tests/release.test.ts` fails the release pull request first.
- **`0.0.0` is the unreleased version**, so the stack's earlier pull requests, which change
  `package.json` without releasing, tag nothing.
- **Only the tagging job has `contents: write`.** The rest of the workflow is read-only.

## D7 — No automated pull request review

**Date:** 2026-10-27 · **Status:** accepted (the owner's decision) · Superseded by D41

The owner turned off Codex's automatic review of pull requests. The shared agent workflow no
longer says a reviewer arrives within minutes: the agent's own review of its diff is the only
one before the owner's, and the stack summary lists review findings from whoever left them.
`scripts/pr-reviews.ts` lists and answers review threads from anyone, and no longer looks for
Codex's notes.

## D8 — A fresh-context review before each pull request

**Date:** 2026-10-27 · **Status:** accepted-by-default

Amends D7, which D41 supersedes; this review stays. With no automated reviewer, the agent's own
pass was the only review before the owner's, and an agent reviewing its own diff reads it through
its own intent. The shared workflow now adds a second review after that pass, by a reviewer with
a fresh context: a subagent, or a new session of any agent. The second app already worked this
way in its slice 4.

- **The brief is the diff, the plan section and the rules**, not the author's conclusions. A
  reviewer handed the author's reading of the change tends to confirm it.
- **Findings come ranked, with file, line and consequence**, so they can be checked and
  answered one by one. Valid ones are fixed in the pull request they belong to; the rest get a
  one-line answer.
- **The diff is the change against the branch below**, reviewed before it is committed, and
  the reviewer only reads. `verify:full` runs again after the fixes, so nothing the reviews
  changed reaches a commit unchecked; the dev-server check comes first, so the reviewers see
  anything it changed.
- **The stack summary lists every finding**, from the agent's own pass, the fresh-context
  review and any review thread, with how each was handled.
- **`CLAUDE.md` names the mechanism for Claude Code**: a subagent started with the Agent tool.
  `AGENTS.md` stays tool-neutral, so another agent can use a new session.

## D9 — The shared permissions refuse the irreversible forms of routine commands

**Date:** 2026-10-27 · **Status:** accepted-by-default (narrowing them is the owner's decision)

The second app's review of `v0.1.1` found the shared allow list wider than the work needs:
`git push *` covered force pushes and remote deletes, `git stash *` covered dropping and
clearing the stash every worktree shares, and `gh api --method GET *` let a later `-X DELETE`
through. The list keeps routine work prompt-free and now closes those forms.

- **Deny rules, not a narrower allow list.** Claude Code evaluates deny, then ask, then allow,
  and an allow rule cannot carve an exception out of a deny. So `git push *` stays allowed and
  deny rules refuse `--force` and `-f` in any position, a `+` refspec, `--delete`, `-d`, a `:`
  refspec, `--mirror`, `--prune`, `--tags`, `--follow-tags` and `--no-verify`, each in the
  positions git accepts it.
  `--force-with-lease` stays allowed: the working agreement allows it on the agent's own
  branches, and the `--force` rules match the flag as a whole word, not as a prefix.
- **The stash.** `git stash *` becomes `push`, `list`, `show` and `apply`; `drop` and `clear`
  are denied rather than asked, so an agent cannot drop even its own entry: an entry left
  behind costs nothing, and the owner clears the stash. `pop` and a bare `git stash` prompt,
  since pop drops an entry another session may own.
- **`git switch` that discards changes or resets a branch** (`-f`, `--force`,
  `--discard-changes`, `-C` and `--force-create`) is denied, as is `git checkout -b` with `-f`
  or `--force`; the rest of `git switch *` and `git checkout -b *` stays allowed.
- **`gh pr edit` and `gh pr comment` stay allowed on any pull request.** The agent edits its own
  stacked pull requests constantly (retargeting, descriptions, the stack summary), and a rule
  cannot tell its pull requests from anyone else's; the working agreement limits them to its
  own. `gh pr comment --delete-last` is denied.
- **`gh api` reads.** A second `-X` or `--method` after the `GET`, and any `graphql` call, ask
  rather than run: ask rules come before allow, so the `GET` entries cannot be widened by a
  later flag.
- **`bun *` stays.** Narrowing it to `bun run`, `bun test` and `bun install` would not contain
  anything, since any script can run any code; `bun publish` is denied, with its `mise exec`
  form, because a deny rule does not match past `mise exec --`. Since D12 the same reasoning
  covers `pnpm *`, `vp *`, `vpx *` and `node *`, which replace the Bun entries; `pnpm publish`,
  `vp pm publish` and `npm publish` are denied, each with its `mise exec` form.
- **The matcher's limits.** The rules match the command text after Claude Code splits compound
  commands and strips wrappers such as `timeout`. They do not match `git -C . push`, combined
  short flags such as `-uf`, or a tag pushed by name, and they are not a security boundary;
  `CLAUDE.md`'s block says so where agents read it.
  A rule ending in `:*` is Claude Code's legacy prefix form, so the `:` refspec rule ends in
  `:**`; Claude Code prints a startup notice for it saying it matches as a wildcard.
- **Checked twice.** `tests/permissions.test.ts` classifies routine and irreversible commands
  under the documented matching rules. A headless Claude Code 2.1.309 run in a checkout with
  this list refused the force, `+`, `--delete`, `:`, `--no-verify` and `stash drop` probes
  (dry runs), ran `--force-with-lease` and `-u` pushes, and asked for a second `-X`.
- **Apps still add allow entries** through `app-kit.json`; the package's ask and deny rules are
  written as they are, and an app entry that a deny rule covers stays refused.
- **The sync writes JSON as Biome formats it.** A list short enough for one line is written on
  one line, as Biome's formatter collapses it; before, a short `ask` list would have failed
  every app's `bun run check` after the sync.

## D10 — The rules both apps follow move into the shared blocks

**Date:** 2026-10-27 · **Status:** accepted-by-default

Adopting `v0.1.1`, the second app kept a section of rules that differ from the shared text, and
the first app moved app-specific text out of the blocks. The rules both apps follow are now shared;
what stays different is named by the app, in its own sections above the block, which the
shared text defers to.

- **The gate:** `verify` before every commit and nothing red committed, `verify:full` before a
  pull request, and the gate's output shown when reporting rather than a statement that it
  passed.
- **Worktrees:** one per stack, from an up-to-date `origin/main`, with `setup` and `verify`
  first. A worktree inside the repository needs its own `bun run setup`, since Bun resolves the
  parent checkout's `node_modules` otherwise; `CLAUDE.md` says so beside its native-worktree
  bullet.
- **Merging a stack:** after a squash merge the branches above it are replayed with
  `git rebase --onto … --update-refs` from the top branch, since they still hold the merged
  commits under their old hashes. The old tip comes from the merged pull request's
  `headRefOid`, which outlives the pruned branch. A stack created as GitHub stacked pull
  requests merges in one action from its top pull request instead. Both are the owner's
  merges; the agent replays.
- **The browser check:** 1280 and 390 pixels, light and dark, the keyboard path through every
  new control, on the worktree's own server and database. The tool is the one the app names,
  `playwright-cli` where it names none: the first app uses `playwright-cli`, and the second app's current
  build brief names another.
- **Pull request descriptions** also name the plan section implemented and, for a UI change,
  what the browser check covered, and reference no local, untracked files.
- **The decision log** defaults to `docs/decisions.md` with the next free D-number, unless the
  app names another log, numbering or format above the block. The second app keeps per-slice logs and
  reserves numbers on `main` first.
- **The dev-server bullet** overrides the global rule for other long-running processes too.
- **The block's first section says where the workflow comes from**: the managed files,
  `kit:sync`, `app-kit.json` and how to upgrade, so each app's copy of that list cannot go
  stale. The `pr-reviews.ts` usage moved into "Stacks and handover" for the same reason. Each
  app drops its hand-written copies of both.

## D11 — The reusable workflow stays called by tag

**Date:** 2026-10-27 · **Status:** accepted (the owner's decision)

The generated `ci.yml` calls `image.yml` at `v<package version>`, not at a commit SHA. An app
that pins every action by SHA, as the first app does (its D36), records this call as an exception.
The tag is the release: sync writes it from the installed package, so bumping the dependency
and syncing moves the workflow with the rest of the kit, and the drift test fails if `ci.yml`
alone moves. For the same reason an app's Dependabot ignores `axelekwall/app-kit*`.

The cost: the lockfile pins the package to a commit, but GitHub resolves `uses: …@v0.1.x` when
the run starts, so a moved tag would change the job that builds and publishes an app's image
without a commit in the app. The mitigation is D6: tags are created only by the release
workflow on a merged bump, `main` is protected, and agents never create or push tags.

## D12 — pnpm, Node 26 and Vite+ replace Bun and Biome

**Date:** 2026-12-01 · **Status:** accepted-by-default (the toolchain itself is the owner's
decision in issue #16)

Bun cannot run on Workers, and wowget's service already runs on pnpm, Node 26 and Vite+. app-kit
takes the same setup, so the apps and wowget share one toolchain.

- **Pins.** Node in `.node-version` (what `setup-vp` installs), its major in `engines.node` and
  the exact version in `mise.toml`; pnpm in `packageManager` and `mise.toml`.
  `tests/toolchain.test.ts`, a managed file, holds them equal and replaces
  `tests/bun-version.test.ts`. `mise.toml` stays for contributors whose shell does not activate
  mise; it is read with a regular expression, since Node has no TOML parser.
- **pnpm settings live in `pnpm-workspace.yaml`**, copied from wowget's service: a catalog for
  `vite`, `vitest` and `vite-plus` with overrides so every package resolves the same ones, and
  `savePrefix: ""` for exact versions. pnpm's default linker is already isolated.
- **Commands are `package.json` scripts run with `vp run`**, not `vite.config.ts` tasks. Scripts
  are not cached by `vp run`, which is what a gate needs, and the command-block test keeps
  reading `package.json`. `typecheck` goes: `vp check` runs the type checks with `typeAware` and
  `typeCheck` on.
- **The formatter keeps the Biome base's style**: 100 columns, double quotes, no semicolons, and
  sorted imports, so the apps' sources change as little as possible when they move. Markdown is
  not formatted: Biome never touched it, and Oxfmt pads every table row to the widest cell, so a
  one-word edit would rewrite the table.
- **Node APIs in the command and the tests.** `Bun.file` and `Bun.write` become `node:fs`,
  `Bun.spawn` becomes `node:child_process`, `Bun.YAML` becomes the `yaml` dev dependency, and the
  tests import from `vite-plus/test`, as wowget's do. Imports name their `.ts` extension, which
  Node's type stripping needs.
- **The package root is found by walking up** from the running file to the `package.json` named
  `@axelekwall/app-kit`, so the same code works from `src/` and, after the build, from `dist/`.
- **`tests/config-bases.test.ts` goes with Biome.** It installed the package with Bun and ran
  Biome and `tsc`; the build's consumer test replaces it with one that installs a packed tarball
  with pnpm and runs on Node.
- **`.claude/settings.json` is unchanged.** Its allow list names `bun`, and pnpm, `vp` and `node`
  commands now prompt. Changing the list needs the owner's approval, so the change is proposed
  rather than made.
- **`image.yml`'s `verify` job moves to `setup-vp`** so app-kit's own CI stays green; the
  workflow itself is replaced later in this stack.

## D13 — The package ships as JavaScript built by `vp pack`

**Date:** 2026-12-01 · **Status:** accepted-by-default (how the build reaches apps is the
owner's decision, still open)

Node does not strip types inside `node_modules`, so the TypeScript source and `.ts` bin that
0.1.x shipped do not run without Bun. `vp pack` (tsdown) builds them into `dist/`.

- **What is built:** the `app-kit` command (`dist/cli/main.mjs`, executable, with its `node`
  shebang) and each code export (`./sync`), as ESM with declarations beside them. The
  configuration bases and the managed files ship as they are. `files` lists exactly what an app
  needs, so the tarball holds no source or tests apart from the managed ones.
- **app-kit's own tests resolve the package to its source.** Each code export has an
  `app-kit-source` condition ahead of `types` and `default`, which only app-kit's own Vitest
  (`ssr.resolve.conditions`) and `tsconfig.json` (`customConditions`) ask for. The unit tests and
  `vp check` therefore never run against a stale `dist/` and need no build first. Apps never ask
  for the condition, and the source is not in the tarball.
- **`verify:full` proves the built package on Node.** After `vp run build`, the `consumer` test
  project packs the package with `vp pm pack`, installs the tarball into a fixture app with the
  same pins, and runs the `app-kit` shim, the managed tests sync wrote (the drift test imports
  `@axelekwall/app-kit/sync` from `node_modules`) and `vp check` against the TypeScript base by
  package name. It installs with `--prefer-offline`, so locally it reuses the pnpm store.
- **Declarations come from Oxc** (`isolatedDeclarations` in app-kit's `tsconfig.json`), not from
  TypeScript: tsdown does not support TypeScript 7 for declarations, and on CI no `typescript`
  package resolves. Exported values carry explicit types as a result.
- **`verify` stays fast:** check and the unit tests. The consumer test needs a build and an
  install, so it is the part of `verify:full` that `verify` does not run.

## D14 — A shared Vite+ configuration replaces the Biome base

**Date:** 2026-12-01 · **Status:** accepted-by-default

`@axelekwall/app-kit/vite-plus` exports two plain objects, `fmt` and `lint`, which an app's
`vite.config.ts` passes to `defineConfig` or spreads to add to. They replace
`@axelekwall/app-kit/biome.json`.

- **Objects, not a wrapped `defineConfig`.** Vite+ has no `extends` for its blocks, and a
  function that merges an app's config into the kit's would hide which keys win. Spreading
  shows it in the app's own file. A key the app sets replaces the shared one whole, arrays
  included, as the module's comment says.
- **Only `fmt` and `lint`.** `vp check` reads those two from the workspace root's config, so they
  must hold the shared rules. `test`, `pack` and `run` differ per app (the Cloudflare Vitest
  plugin, the SPA build), and the TypeScript base stays a `tsconfig.json` export.
- **`vite-plus` is a peer dependency, at the exact version** app-kit is checked with. The export
  imports only its types, but the options it sets must exist in the Vite+ an app runs.
- **The contents** are D12's choices, moved: the Biome base's style, Markdown unformatted, and
  Oxlint with the Vite+ plugin's `prefer-vite-plus-imports` rule and type-aware checks, as
  wowget's service has. app-kit's own `vite.config.ts` imports the same objects by relative path.
- **Vite+ can no longer read these blocks without running the config.** It then loads the
  config through Vite, which `vp check` does by itself. The consumer test shows an app's
  `vp check` picking up both blocks from the installed package.

## D15 — `worker.yml` replaces `image.yml`

**Date:** 2026-12-01 · **Status:** accepted-by-default (its shape is the owner's decision in
issue #16)

The reusable workflow follows wowget's service CI: the gate, a deploy dry run of the build it
made, and on `main` the D1 migrations, then a deploy of that same build. The standalone image
is opt-in.

- **One job for the gate and the deploy.** The dry run and the deploy use the files the gate
  built, so nothing is rebuilt between the check and the upload. Splitting them into jobs would
  need an artifact upload and download for no gain.
- **The steps are the app's scripts, by name:** `verify:full` (the gate, including the build),
  `deploy:check` (`cf deploy --prebuilt --dry-run`), `migrate:remote` and `deploy:prebuilt`. The
  workflow does not know what they run, so an app on `cf`'s next release, or with an extra step,
  changes its scripts and not the workflow. The names come from wowget's service, apart from
  `verify:full`, which is the apps' gate. What `migrate:remote` runs is the migration standard's
  (#17).
- **Migrations before the deploy**, as wowget does: the standard allows only migrations the
  running Worker tolerates, so the old Worker keeps working until the new one is live. If the
  deploy fails, the schema is ahead of the code, which those migrations allow.
- **Inputs:** `app`, `working-directory` (default `.`), `deploy` (default on; off runs the gate
  and nothing that needs Cloudflare), `image` (default off), `time-zone`, `variables`, and the
  smoke test's two values from D5. `variables` takes `NAME=value` lines into the job's
  environment, so an app passes values its `cloudflare.config.ts` reads, such as a database id
  from the caller's `vars`, without the workflow naming them. A line that is not `NAME=value`
  fails the job.
- **Secrets by name:** `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, both optional. The
  generated caller passes `secrets: inherit`. The token is only given to the migration and
  deploy steps on `main`; a pull request, from a fork included, runs the gate and the dry run
  without it, as wowget's does.
- **The image job builds the Dockerfile itself.** With Bun, the workflow cross-compiled a binary
  and the Dockerfile copied it. A Node image builds in its Dockerfile, so the workflow only runs
  `docker build`: amd64 for the smoke test, arm64 for the push. QEMU is set up for the arm64
  build; a Dockerfile whose build stage runs on `$BUILDPLATFORM` does not need it. The smoke test
  is D5's, against the standalone target's contract.
- **Actions stay pinned by commit**, as in `image.yml`, with `setup-vp` and `setup-qemu-action`
  added.
- **Not exercised here.** app-kit has no Worker and no Dockerfile, so its own CI runs the
  workflow with `deploy` and `image` off. The dry run, the migrations, the deploy and the image
  jobs first run in an app's adoption pull request, as the image jobs did in the first app's.
- **The generated `ci.yml` calls `worker.yml`** and passes `secrets: inherit`. Its `image`
  input now defaults to off, where `image.yml`'s defaulted to on, and `deploy` defaults to on, so
  an app moving from `image.yml` needs the four scripts or `"deploy": false`. The release's
  upgrade notes say so. Sync's handling of the new
  inputs, a working directory and several apps is the next pull request.

## D16 — Sync works on the repository, which may hold several apps

**Date:** 2026-12-01 · **Status:** accepted-by-default (an app in a subdirectory is the
owner's requirement in issue #16)

wowget will hold an app-kit Worker in `admin/` beside its `service/` Worker and a PowerShell
client. So an app is a directory with an `app-kit.json`, and a repository may hold several.

- **The repository is the unit.** `sync` and `check` find the repository root (the nearest
  directory above with a `.git`, or the starting directory without one) and every
  `app-kit.json` under it, skipping `node_modules`, `dist` and dot directories. Run from the
  root or from any app, they do the same thing, so the drift test in each app checks the whole
  repository.
- **Root files and app files.** The agent workflow belongs to the repository: the blocks in the
  root `AGENTS.md` and `CLAUDE.md`, `.githooks/pre-push`, `scripts/pr-reviews.ts`,
  `.claude/settings.json` and the workflows sit at the root. The managed tests sit in each app,
  which runs them with its own Vitest. Git runs hooks from the root, so `core.hooksPath
  .githooks` from an app's `setup` still finds the hook.
- **One settings file for all apps.** Its allow list is the shared list with every app's extra
  entries appended, in the order the apps sort, each once. Writing one app's list would undo the
  other's.
- **A workflow per app.** An app at the root keeps `.github/workflows/ci.yml`, named `ci`, as
  before. An app in a directory gets `.github/workflows/<app>.yml`, named after it, triggered
  only by changes under its directory or to the file itself, and calling `worker.yml` with that
  `working-directory`. Two apps that would write one file are refused. The concurrency group is
  the workflow name and the ref, so each app's deploys queue separately.
- **New `ci` keys:** `deploy` and `variables`, passed through to `worker.yml`. `variables` is an
  object of environment names to one-line strings, usually `${{ vars.X }}` expressions, written
  as the input's `NAME=value` lines.
- **The command block of an app in a directory** lives in an `AGENTS.md` in that directory,
  which `tests/agents-commands.test.ts` reads and names when it is missing. Codex reads nested
  `AGENTS.md` files after the root's; Claude Code reads nested `CLAUDE.md` files, so the app
  also has a `CLAUDE.md` holding `@AGENTS.md`. `tests/toolchain.test.ts` checks `mise.toml`
  only where the app has one.
- **Edges.** Outside a git checkout (an archive or a build context), the root is the highest
  directory above whose `AGENTS.md` holds the shared block, so an app's drift test still finds
  it. The search for apps does not enter a nested repository. An app's directory may hold only
  letters, digits, `.`, `_`, `-` and `/`, since it goes into the workflow's paths filter. Each
  app's filter also lists the shared root files, so a change to those alone is still checked.
- **Sync only replaces its own workflows.** A workflow it generates starts with a "Managed by
  app-kit" line. It refuses to overwrite a file at its path without that line (wowget has
  hand-written workflows), and it reports and removes a generated workflow no app writes any
  more, after an app is renamed or loses its `ci`.
- **One app-kit version per repository.** Each app's drift test checks the whole repository
  against its own installed app-kit, so two apps on different versions fail each other's test.
  The adoption notes say to bump them together.
- **A path-filtered workflow reports no checks** for a change outside its directory, so a branch
  protection rule cannot require its checks. The apps have no branch protection today.

## D17 — The app standard and the plan live in this repository

**Date:** 2026-12-01 · **Status:** accepted-by-default (moving them is issue #16's decision)

The standard (`docs/app-standard.md`) and the plan (`docs/plan.md`) were the owner's
infrastructure documents, outside this repository. They now live beside the code that
implements them, rewritten for the Workers direction and the client stack.

- **Copied, then rewritten.** The text that still holds is kept: the principles, the auth model,
  the rejected options. What changed with #16 is rewritten: Workers and D1 first and a Node image
  second, the toolchain, the app contract per target, the client stack from the issue's comment,
  the CI from D15, and sync from D16.
- **Nothing about the owner's infrastructure.** This repository is public, so host, cluster and
  network details are left out, as are links into the private repository. The standalone image
  is described by its contract, not by where it runs.
- **The database section only summarises #17**, which decides the contract and the migration
  standard, and links to it. Auth under a path prefix is #18.
- **The README stops pointing elsewhere**, and `AGENTS.md` reads the two documents here.
  `start-prompt.md`, the prompt for the first session of phase 0, is removed: later sessions
  resume from the plans' progress logs.

## D18 — The built package ships as a tarball on each GitHub release

**Date:** 2026-12-01 · **Status:** accepted (the owner's decision). Amends D1 and D6.

With a build step (D13), a git dependency at a tag no longer works: git does not track `dist/`.
The owner chose a tarball attached to each tagged GitHub release over publishing to npm.

- **Apps depend on the release URL:**
  `"@axelekwall/app-kit": "https://github.com/axelekwall/app-kit/releases/download/v<version>/app-kit-<version>.tgz"`.
  pnpm records the tarball's integrity in the lockfile, so a changed file fails the install.
  Still no registry, account or token (D1).
- **`release.yml` builds what it releases.** On a merged bump its `build` job runs
  `vp run verify:full`, which builds `dist/` and installs the packed package into a fixture app,
  then packs the package as `app-kit-<version>.tgz` with the version's `CHANGELOG.md` section as
  notes. Its `release` job downloads them and creates the GitHub release `v<version>` on the
  merge commit. Creating the release creates the tag, which workflows still call `worker.yml` at
  (D11). This replaces D6's lightweight tag with no release object.
- **Only the job that runs no project code can write.** The build installs dependencies and runs
  tests with a read-only token and no persisted credentials; the `release` job, with
  `contents: write`, only downloads the artifact and calls `gh release create`. A compromised
  dependency therefore cannot push a tag or replace an asset. The workflow decides from whether
  the release exists, not the tag, so a tag without a release on the merge commit still gets
  one. A tag on another commit, such as 0.1.x's, gets none, since the tarball would be built
  from the merge commit rather than the tag's. It runs one at a time with every pending run
  queued (`queue: max`), since each run releases the version at its own commit.
- **The package name stays `@axelekwall/app-kit`**, and `private` stays set so nothing publishes
  it by accident. A later move to npm changes only each app's dependency spec, not its imports.
- **The cost:** Dependabot and Renovate do not bump a URL dependency, which the apps already
  ignore (D11), and an app upgrades by editing the URL. A release asset can be replaced by
  anyone with write access; the lockfile's integrity check catches that, and GitHub's immutable
  releases setting, which the owner can turn on, prevents it.

## D19 — One database contract, split by runtime, with errors recognised where caught

**Date:** 2026-12-02 · **Status:** accepted (the owner's decision)

The design is `docs/plans/db-contract.md`, for issue #17.

- **Batch-only.** Shared code holds an `AppDatabase`: Drizzle's async SQLite database with
  `batch` and without `transaction`. D1 refuses `BEGIN`, so a write that depends on a read uses
  a guard inside the batch or `.returning()` afterwards. This removes the second app's transaction
  boundary, which the plan had left to that app.
- **Split by runtime:** `/sqlite` (Web APIs only), `/sqlite/d1`, `/sqlite/node` and
  `/sqlite/testing`. A Worker bundle never imports `node:sqlite`, and Node code never imports
  `cloudflare:*`. The issue had one `/sqlite` export for both adapters.
- **`/sqlite` holds more than the plan gave it:** the contract types, error recognition and the
  guard helpers, besides the open-and-migrate lifecycle.
- **The migration check runs from the bin** (`app-kit check-migrations`), with its rules as
  functions in `/sqlite`. The issue had `/sqlite` export it.
- **Errors are recognised, not translated.** `constraintViolationOf` reads the driver's error
  where it is caught: D1's `(extended: SQLITE_CONSTRAINT_…)` message text or `node:sqlite`'s
  `errcode`. The D1 adapter stays plain Drizzle. The first app, which throws `ConstraintViolation`
  from its adapter today, changes its catch sites.

## D20 — The migration standard: `d1_migrations` on both targets, checked in CI

**Date:** 2026-12-02 · **Status:** accepted (the owner's decision)

- **One bookkeeping table.** The Node applier writes `d1_migrations` exactly as `cf` and the
  Vitest plugin do: the same columns, and the migration's path relative to the folder as its
  name. A database keeps its history when it moves between D1 and the standalone build.
- **No hash on either target.** `d1_migrations` records names only, so the open-time refusal of
  an edited migration goes. The CI check replaces it: against the pull request's base, it
  refuses a change to or removal of an existing migration (with a one-time `--squash`
  exception for the baseline).
- **Foreign keys on during Node migrations**, for parity with D1, where they cannot be turned
  off. A rebuild that would fail or delete rows on D1 then does the same in the Node tests.
- **Migrations are bundled by the build step** into the standalone build; the image holds no
  `migrations/` folder.
- **Journal mode is an `openDatabase` option**, WAL by default. The second app keeps its rollback
  journal.
- **The cascade rule reports untestable tables.** The check replays migrations with a
  generated row per table. A table whose `CHECK` constraints refuse the generated row is
  reported, and an app may supply its own row for it.
- **`worker.yml` checks foreign keys after applying.** It runs `PRAGMA foreign_key_check`
  through `cf d1 query` and fails the job on any row, before the deploy.
- **wowget stays out** of the standard until it moves to Drizzle. Its flat layout works with
  `cf`'s defaults.

## D21 — Data moves through the D1 HTTP API

**Date:** 2026-12-02 · **Status:** accepted (the owner's decision)

`cf` 1.0 rc has no export or import. A small app-kit script moves an app's data between a
standalone file and D1 through the D1 HTTP API's export and import, as a data-only SQL dump.
It reads the API token from the environment. Wrangler is not used, so apps keep one Cloudflare
CLI.

## D22 — `/sqlite`'s core: an optional Drizzle peer, the innermost error decides

**Date:** 2026-12-02 · **Status:** accepted-by-default

Implementation choices in the first pull request of #17's stack, inside D19:

- **`drizzle-orm` is an optional peer dependency, at the exact version** app-kit is tested with
  (`1.0.0-rc.6`), and a dev dependency here. An app that does not import `/sqlite` installs
  nothing for it. The plan lists Drizzle among the peers already; optional is new.
- **`constraintViolationOf` reads only the innermost error of the cause chain.** The design said
  "wherever it sits in the cause chain". Drizzle's wrapper quotes the query in its message, and
  its parameters too when the driver's `paramsInErrors` option is set, so reading every level
  would let a literal or parameter that contains D1's error text pass for a violation. The innermost error is the driver's on every path the spikes saw: Drizzle wraps
  the driver's error, D1's binding puts its bare text as the cause, and batches throw the
  driver's error unwrapped.
- **`target` is empty for a foreign key**, where SQLite names nothing.
- **`chunkRows` counts bound parameters per row**, not columns: Drizzle binds one for every
  column with a value, a `.default()` or a `$defaultFn`, so a count of the row object's keys
  can go over D1's limit. It takes a reserve for the statement's other parameters.
- **`changedRows` throws** on a value that is not a `run()` result, rather than returning 0,
  which would read as "stale".

## D23 — The Node adapter's details

**Date:** 2026-12-02 · **Status:** accepted-by-default

Inside D19 and D20, for `/sqlite/node`:

- **`run()` returns `{ changes, lastInsertRowid }`** as numbers, not D1's `{ success, meta }`.
  Shared code reads the count through `changedRows`, which accepts both; mimicking D1's whole
  `meta` would invent values Node does not have.
- **Integers are read as bigints and returned as numbers.** Reading bigints keeps `node:sqlite`
  from throwing on an integer above 2^53; converting every bigint in a row, not only typed
  columns, makes a raw `sql` field a number as on D1, where the codecs alone would leave it a
  bigint that `JSON.stringify` refuses.
- **`nodeDatabase` takes an open `DatabaseSync`** and adds `close()`. Opening, pragmas and
  migration stay with `openDatabase` (a later pull request), so tests can hand it a
  `:memory:` file.
- **`applyMigrations` takes the migrations, not a folder.** The standalone build bundles them
  (D20); `readMigrations` reads a folder for tests and tools.
- **A migration that leaves new broken references is rolled back** with its `d1_migrations` row,
  naming each foreign key whose violation count grew. Counts per key, not rows, since a rebuild
  renumbers rowids. Statements are prepared per call, without a cache,
  since dynamic `IN` lists and chunked inserts would grow one without bound.

## D24 — The behaviour suite and the workerd project

**Date:** 2026-12-02 · **Status:** accepted-by-default

Inside D19, for `/sqlite/d1`, `/sqlite/testing` and app-kit's own tests:

- **The suite imports `vite-plus/test`**, as the apps' tests do; `vite-plus` is already a
  required peer. The plan had `vitest` as an optional peer for it; that is not needed.
- **It brings its own tables** (`CONTRACT_SCHEMA`, dropped by `CONTRACT_TEARDOWN`), prefixed
  `contract_`, so it runs against any empty database. On workerd, storage is shared between
  tests, so the D1 setup drops them before and after each test.
- **app-kit's workerd project declares its D1 binding in Miniflare options**, with no
  `cloudflare.config.ts` and no `cf` dev dependency; the plan had a test-only config file.
- **`tests/workerd/` has its own `tsconfig.json`** with Workers' types and no DOM, excluded from
  the root one, which keeps the DOM library the Node code is checked with.
- **`d1Database` types its binding as Drizzle's `AnyD1Database`**, so the published
  declarations do not need `@cloudflare/workers-types`.
- **`pnpm-workspace.yaml` allows the build scripts of `workerd` and `esbuild`**, which the
  Cloudflare plugin brings in, as wowget's service does; pnpm refuses a fresh install with them
  ignored. The consumer fixture copies the file and so allows them too.
- **The workerd test environment has `Buffer` without `nodejs_compat`**, from the plugin, so the
  suite's bytes check asserts a `Uint8Array`, which both a `Buffer` and a plain array pass.
- **Apps inline app-kit in Vitest to run the suite.** Vitest loads `node_modules` outside its
  module graph, so the built suite's `vite-plus/test` would reach a Vitest with no runner state.
  `test.server.deps.inline: ["@axelekwall/app-kit"]` fixes it; the suite turns the resulting
  error into one that names the setting. Taking the test functions as parameters would avoid
  the setting, at the cost of every call site. The consumer test runs the published suite.
- **`test` runs the `unit` and `workerd` projects**, so `verify` and CI run the suite on both
  targets.

## D25 — The open lifecycle and baseline adoption

**Date:** 2026-12-02 · **Status:** accepted-by-default · Amended by D39: the
`locked` refusal, `synchronous`, `mode=rw`, when a retry reuses a copy

Inside D19 and D20, for `openDatabase` and `adoptBaseline` in `/sqlite/node`:

- **Schemas are compared by what SQLite reports, not by their SQL.** The plan compared
  `sqlite_master` text with whitespace and quoting normalised. A file's `CREATE TABLE` records
  its history: `ADD COLUMN` appends, a rebuild renames, and Drizzle Kit 0.x and 1.0 spell the
  same table differently. 1.0 names foreign keys, writes `.unique()` inline where 0.x wrote a
  unique index, drops `NOT NULL` from a text primary key, and leaves the table off a column in
  a CHECK. A text comparison would refuse every real file. Tables are compared through
  `table_xinfo`, `foreign_key_list`, `index_list` and `index_xinfo`, plus what those do not
  report, read from the SQL clause by clause: each column's COLLATE, ON CONFLICT and generated
  expression, the CHECK expressions, and DEFERRABLE per foreign key. **Ignored:** column order,
  `NOT NULL` on a primary-key column, a column's own table as a qualifier, whether a unique
  index on plain columns is named or a constraint, and the case and spacing of unquoted SQL.
  Quoted identifiers and string literals are compared as written, so a bare and a quoted name
  differ, which refuses rather than matches. A virtual table, a trigger and a view are compared
  by their whole SQL. A false match is the costly error, since adoption drops Drizzle's journal,
  so the tests move or change each clause the pragmas miss. One app's real pre-squash history
  matched the baseline Kit 1.0.0-rc.6 generates from its schema.
- **The baseline is the first migration in `cf`'s order.** Later migrations then apply as
  pending in the same open, so a release can carry the baseline and a new migration.
- **The adoption check runs in the read-only inspection** and again inside `BEGIN IMMEDIATE`
  on the writing connection, so a refusal changes nothing and two processes cannot both adopt.
  `d1_migrations` is created with the baseline's row in that transaction.
- **A file with data is copied before adoption**, even with nothing else pending, since the
  copy is the only way back to Drizzle's journal.
- **Old copies are pruned only after the migrations succeed, and a retry reuses the copy
  taken for the same migration.** The first app prunes before migrating, so a supervisor restarting
  a build whose migration fails would prune the copy from before the release. A failed
  migration rolls back, so the earlier copy still holds the file.
- **Refusals on the writing connection come before the journal-mode switch**, so one found
  there, after another process changed the file, still changes nothing.
- **The copy is named after the migration's folder** (`app.before-20261201154432_init-<ms>.sqlite`),
  since a migration's name holds a `/`.
- **A refusal for an unknown applied migration names it** (`unknown`) instead of counting, since
  names are not numbered.
- **`temporaryDatabase` takes the migrations, empty by default, and `relations`**, and lives in
  `/testing` as the plan says. Its `dispose` is synchronous, since closing a `node:sqlite` file
  is.

## D26 — The migration check's details

**Date:** 2026-12-02 · **Status:** accepted-by-default · Amended by D38: a default
base, a value from an `IN` list, warnings

Inside D20, for `app-kit check-migrations`:

- **The rules that need no database are functions in `/sqlite`**: `checkLayout`,
  `checkStatements`, `checkHistory` and `splitStatements`, built on one SQL tokenizer
  (`tokenize`) that the schema comparison also uses. The replay needs `node:sqlite`, so
  `replayMigrations` is in `/sqlite/node`. The command reads the folder, git and the rows file,
  and composes them.
- **The replay runs each migration in one transaction**, as D1 does, so
  `defer_foreign_keys` behaves as it will there. A migration's own transaction statements are
  skipped (rule 4 reports them). It goes on after a migration with a problem and stops at the
  first that fails, since later ones build on it.
- **A loss counts only in a table the migration does not name for it**: deleted rows in a table
  it has no `DELETE FROM` (or `UPDATE OR REPLACE`) for, and references cleared by
  `ON DELETE SET NULL` or `SET DEFAULT`, beyond the rows deleted, in a table it does not
  `UPDATE`. A migration that prunes a table on purpose passes; a backfill beside a rebuild of
  the table's parent that cascades into it does not.
- **Only ordinary tables are seeded and counted.** A virtual table and its shadow tables belong
  to their module, and a generated row there means nothing.
- **Each empty table gets one generated row before each migration**, parents first: a value of
  the column's type affinity, and a foreign key's columns from a row of its parent. Integers are
  7340033 first, so a seed migration's own `id = 1` does not collide, then 1, for a CHECK such
  as `IN (0, 1)`. It tries
  every column first, so CHECKs and indexes on optional ones are exercised, then only the
  required ones. A table that still refuses is **untestable, which fails the check**: a warning
  would be skipped. `--rows <file>` takes `INSERT`s, each run when its table is empty.
- **Rule 6 compares a base migration's bytes**, so any edit, whitespace included, counts as a
  change. `--squash` needs `--base`.
- **`RELEASE` is refused with `SAVEPOINT`**, which the plan's list left out. Dotfiles in the
  folder are ignored, so a stray `.DS_Store` does not fail it.
- **The command exits 1 on any problem** and 2 on bad arguments, as `app-kit check` does.

## D27 — `/sqlite/vitest` and `migrationsBefore`

**Date:** 2026-12-02 · **Status:** accepted-by-default

Inside D19, for the workerd side of an app's migration tests:

- **`migrationsBefore` is in `/sqlite`, not `/sqlite/vitest`** as the plan listed it. It runs
  inside a workerd test, which cannot import the plugin's Node side that `/sqlite/vitest`
  imports. It is generic over anything with a `name`, so it splits the plugin's
  `D1Migration[]` and the Node applier's `Migration[]` alike, and takes a full name or a
  folder.
- **`d1TestMigrations` passes the folder in the pattern** (`<dir>/*/migration.sql`), which the
  plugin requires, so names come out as `cf` records them.
- **`@cloudflare/vitest-plugin` is an optional exact peer**, like Drizzle, and stays external in
  the build; the consumer test checks the import is left for the app.
- **app-kit's workerd project applies a fixture folder** with the plugin's `applyD1Migrations` and
  compares `d1_migrations`' names and columns with what `applyMigrations` writes for the same
  folder, computed on Node in `vite.config.ts` and passed as a binding.

## D28 — The migration checks in CI

**Date:** 2026-12-02 · **Status:** accepted-by-default

Inside D20, for `worker.yml`:

- **The history check runs in the app's own `verify`**, not in a step of its own. On a pull
  request `worker.yml` sets `APP_KIT_MIGRATIONS_BASE=HEAD^1`, which `app-kit check-migrations`
  takes when `--base` is absent. The checkout is two commits deep, so `HEAD^1` is the base the
  merge commit was made from: a base that moved on since cannot make a migration look removed.
  The folder stays the app's (`--dir` in its script), and `worker.yml` needs no new input.
- **The squash pull request is allowed by the label `squash-migrations`**, which sets
  `APP_KIT_MIGRATIONS_SQUASH=1`. Adding the label does not start a run, and a re-run reuses the
  old event without it: push again. The callers' triggers are not widened to `labeled`, which
  would run every app's CI on every label.
- **A push to `main` is not held to its parent.** Two pull requests, each green against the old
  base, can still land out of order when branch protection does not require branches to be up
  to date. Checking `HEAD^1` on `main` too would catch that, but the label is not there on a
  push, so the squash would then fail on `main`. Requiring up-to-date branches closes the gap.
- **The post-apply check is an app script, `migrate:check`**, beside `migrate:remote`, so the
  database is named in one place, the app's `package.json`, and `cf` is the app's. It runs
  `app-kit check-foreign-keys <database>`, which asks through `cf d1 query --batch`, the form
  the remote check used, and fails closed: a non-zero exit, output that is not one
  `{ results, success: true }`, or any row fails the job. Since 0.3.1 the argument is the
  database's id, read from a repository variable, as `cf` 1.0.0-rc.6 refuses names (the app
  standard's Build and CI).
- **app-kit's own `verify` runs the check on its fixture migrations**, so its CI exercises the
  pull-request path, in the `worker / verify` job (the required `verify` job sets no base). A
  change to those fixtures needs the label too. The post-apply check has not run against D1; its first run is an app's
  first deploy.

## D29 — The data move's details

**Date:** 2026-12-02 · **Status:** accepted-by-default

Inside D21, for `app-kit d1-data`:

- **A command of the `app-kit` CLI**, `push <file> <database-id>` and `pull <database-id>
  <file>`, rather than a script an app copies. It calls the HTTP API with `fetch`, with the
  token and account from `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, the names `cf`
  reads.
- **Rows only, into an empty side.** Both sides get the schema from the migrations first
  (`cf` applies the baseline; `openDatabase` builds the file). The move refuses a receiving
  side whose app tables hold rows, so it never merges. Bookkeeping (`d1_migrations`,
  `__drizzle_migrations`, `sqlite_sequence`, `_cf_…`) and virtual tables stay with each side;
  generated columns are left for each side to compute.
- **Our dump is one `INSERT` per row**, parents before children and after `PRAGMA
  defer_foreign_keys = on`, with literals that keep each value's storage class: integers
  exact, REALs with a decimal point (`-0.0` too), blobs as `X'…'`, text with a NUL byte as
  `CAST(X'…' AS TEXT)`. AUTOINCREMENT counters follow the rows, so ids of deleted rows are not
  handed out again; a pull takes D1's.
- **A push refuses before writing anything** when a statement is over D1's 100 KB limit, or
  when the file has `INSERT` triggers, which D1 would run on every imported row. The app drops
  such a trigger in a migration before the move and creates it again after. A pull drops them
  inside its transaction and creates them again before the commit.
- **A pull reads D1's data-only export** and refuses any statement that is not an `INSERT`, a
  `PRAGMA defer_foreign_keys` or a `DELETE FROM sqlite_sequence`, so a dump with schema in it
  cannot half-apply. It applies the rows in one transaction and rolls back on a broken
  reference, or when any table's count differs from D1's own `count(*)`.
- **A push checks every table's count on D1 afterwards** through the query endpoint. D1 has no
  rollback for an import; a mismatch is reported with Time Travel as the way back.
- **The API calls follow Wrangler's `d1 execute --file` and `d1 export`**: both poll until
  `status` is `complete` and fail on `success: false` or `status: "error"`; an export's
  download is the completed answer's `result.signed_url`; an `init` without `upload_url`
  means D1 already holds the upload and is processing it. A pull exports only the app's
  tables, and refuses a schema with virtual tables, since D1 cannot export a database that has
  them.
- **Tested against a local stand-in** for the API, built from Cloudflare's documented import
  and export flows. It has not run against D1; its first run is an app's first move.

## D30 — Which pre-migration copies `openDatabase` prunes

**Date:** 2026-12-07 · **Status:** accepted-by-default

Issue #43: pruning took any `<stem>.before-<anything>-<digits><ext>` for a copy, so an app's own
`app.before-reset-2.sqlite` sorted as the oldest copy and was deleted first.

- **A copy is a name `copyBeside` writes**: `<stem>.before-<folder>-<13 digits><ext>`, where the
  folder is one of the migrations `openDatabase` was given. Both pruning and the retry's reuse
  of an earlier copy go through that match.
- **The stamp is padded to 13 digits**, so an injected clock that returns a small number still
  names a copy the match recognises. `Date.now` has 13 digits until the year 2286.
- **Copies taken before a migration that is no longer shipped are kept**, for example after a
  squash. They are never pruned; the owner deletes them. Deleting a file the match is unsure of
  is the failure this fixes.
- **`preMigrationCopies(path, migrations?)` keeps its one-argument form**, which still lists
  every 13-digit copy, so 0.3.1 stays a patch. With the migrations it lists what pruning sees.

## D31 — The plugin gate and `deploy:check` with deploys off

**Date:** 2026-12-07 · **Status:** accepted-by-default

Issue #44, items 1 and 2.

- **`workerPlugins(env, plugins)` wraps Vite+'s `lazyPlugins`** rather than copying
  the first app's gate (`serve`, or `production` mode). `lazyPlugins` skips the factory exactly
  when Vite+ loads the config for its metadata (`check`, `lint`, `fmt`, the task lookup,
  editor tooling), which is when the plugin's emptying of `.cloudflare/output` does harm.
  The first app's gate also drops the plugin from a build in any mode but `production`, so
  `cf build --mode staging` would build no Worker and say nothing.
- **`test` and `standalone` modes get no plugin**, as in the first app: Vitest's workerd project
  uses the Vitest plugin, and the standalone Node build replaces the environments the
  Cloudflare plugin sets up. The mode says this without reading `process.env.VITEST`.
- **The plugins come as a function**, so `/vite-plus` gains no dependency on
  `@cloudflare/vite-plugin` and the plugin is not constructed when it is not used.
- **The test is in the consumer project**, against the built package: a fixture app's
  `vite.config.ts` gates a stand-in plugin that removes `.cloudflare/output` on a build, as the
  Cloudflare plugin does, and `vp check` must leave the output while `vp build` does not. The
  stand-in keeps the Cloudflare plugin and `cf` out of app-kit's dependencies; the real plugin
  (2.0.0-rc.6) was checked the same way by hand. With vite-plus 1.8.0 a plain `vp run` of a
  script does not load the config, and `vp check` does, so the test runs `vp check`.
- **No managed test in the apps.** It would need each app's build inside its own tests. With
  `deploy:check` now run on every pull request, an app whose config deletes its build fails in
  CI instead.
- **`worker.yml` finds the script through `vp run --json`**, matching the task's package to the
  working directory, so a Vite+ task counts as well as a `package.json` script, and a task of
  another package in the same workspace does not. A graph it cannot read fails the step rather
  than reading as "no script".
- **With deploys on, a missing `deploy:check` still fails** the job, with a message naming it,
  as `vp run deploy:check` did before.

## D32 — The history rule after a move or from flat files

**Date:** 2026-12-07 · **Status:** accepted-by-default

Issue #45, item 1: the rule read only `<dir>/*/migration.sql` on the base, so a squash from
Kit 0.x's flat files, or one that also moved the folder, passed without `--squash`.

- **Flat files count on both sides.** On the base, `<dir>/<name>.sql` is a migration named
  `<name>.sql`, as `cf` would have recorded it. On the branch, such a file is still refused by
  the layout rule, and it is also compared, so an edited one reads as changed rather than
  removed.
- **A moved folder is found, not declared.** When `<dir>` holds no migration on the base, every
  other folder on the base that holds `*/migration.sql` or Kit 0.x's `meta/_journal.json`, and
  holds no migration in the app now, is taken as the folder's earlier place, even if the folder
  itself is left with other files in it. The issue proposed
  naming the folder in `app-kit.json`; that would need a new key there, declared on the base
  before the move, and a branch that moves the folder could still name the wrong one. A folder
  that still holds migrations, such as a test fixture, is never taken. The cost: a branch that
  adds an app's first migrations and also deletes such a folder is refused, and is split.
- **A move alone passes.** Names are relative to the folder, as `cf` records them, so the same
  migrations with the same SQL compare equal.

## D33 — vite-plus 1.10.0, with the catalog's core moved in step

**Date:** 2026-12-14 · **Status:** accepted-by-default

vite-plus 1.9.0 and 1.10.0 seemed to break the workerd tests: wowget#109 (Dependabot, 1.8.0 to
1.10.0) failed 12 of 15 test files with "Cannot read properties of undefined (reading
'config')" and "Vitest failed to find the current suite".

- **The cause is the catalog, not vite-plus.** Dependabot bumped `vite-plus` and left the
  catalog's `vite` at `npm:@voidzero-dev/vite-plus-core@8.3.8001`, the core of 1.8.0. The
  `vite@*` override does not replace vite-plus's own `vite` dependency, an `npm:` alias to its
  core, so the lockfile holds both cores and two peer variants of `vitest@5.1.2`: vite-plus's,
  where `vp test` sets the runner up, and the project's, which `@cloudflare/vitest-plugin`
  resolves inside workerd. Vitest is 5.1.2 in every case. In app-kit, each vite-plus with its own
  core passes (1.9.0 with 8.4.0, 1.10.0 with 8.4.2000) and each mixed pair fails (1.8.0 with
  8.4.2000, 1.9.0 or 1.10.0 with 8.3.8001). wowget#109's branch with only the core moved passes
  all 15 files, on app-kit 0.3.0. voidzero-dev/vite-plus#3619 is the same split from another
  cause, a `vite` peer the override did not reach.
- **app-kit moves to 1.10.0**, the newest release: the peer dependency and the catalog, with
  the core 1.10.0 depends on. No workaround in app-kit's code: with the pair in step, one Vitest
  is installed.
- **The workflows need no change.** `setup-vp` installs the vite-plus the catalog names when it
  has no `version` input, as `ci.yml`, `worker.yml` and `release.yml` have it.
- **A global vite-plus from npm is a second, separate cause.** mise's `npm:vite-plus` runs the
  package's own `bin/vp`, the local entry point, which does not hand over to the project's
  vite-plus as the native global binary does. Its `vp test` runs its own Vitest, and the
  workerd tests fail with the same errors even at the same version (1.10.0 global and local).
  `vp run test` and `./node_modules/.bin/vp` pass. That is machine configuration, outside the
  repositories; the contract suite's error names it.
- **A guard in app-kit, not yet in the apps.** `tests/peer-dependencies.test.ts`, app-kit's own,
  holds the catalog's `vite` to the core the installed `vite-plus` depends on. The same check in
  the managed `tests/toolchain.test.ts` would turn a Dependabot bump into a clear failure in
  every app, but it changes a managed file for every app and is left to the owner. Until then an
  app's Dependabot ignores `vite-plus`: in wowget#109 it bumped `vite-plus` and left the core alias.

## D34 — `/auth` and `/server` as extracted from the first app

**Date:** 2026-12-14 · **Status:** accepted-by-default

Implementation choices in the first pull request of #42's stack ([plan](plans/auth.md)). The
behaviour is the first app's; these are the places where moving it into the package needed a
choice.

- **Hono 5.0.3, an exact optional peer** and a dev dependency, as D22 does for Drizzle: an app
  that imports neither `/auth` nor `/server` installs nothing for it. 5.0.3, the newest 5.0.x,
  was published on 2026-12-14, inside pnpm's default one-day release age, so
  `pnpm-workspace.yaml` excludes exactly `hono@5.0.3` from that rule until it is older.
- **`uqr` is the package's first runtime dependency**, for the QR code of a new key's sign-in
  link, as in the first app. It is small, pure JavaScript and has no dependencies of its own.
- **The app's name replaces the first app's.** `createAuth({ app })` takes a name of lowercase
  letters and digits with single hyphens, at most 32 characters, checked at setup. Keys are
  `<app>_` and 32 random bytes in base64url, as the standard says, and the name is the Bearer
  realm; `title` is the name the pages show. The shape check of a key compares the prefix as
  text and the rest against a fixed pattern, so a name never becomes part of a regular
  expression. With the first app's name as `app`, the keys, the HKDF purposes, the hashes and the
  cookie are the first app's, byte for byte.
- **The tables ship as SQL**, in `migrations/auth/20261214120000_auth/migration.sql`, which an
  app copies into its own migrations, and `verify` holds them to `check-migrations`. The tests
  make their tables from that file on both targets. The Drizzle tables the store uses are
  private to it: `isolatedDeclarations` cannot type an exported `sqliteTable` without spelling
  out Drizzle's column types. An app reads the tables through the store, not through Drizzle.
- **`access_keys.scope` is checked for length only (1 to 64), not `IN ('read', 'write')`.**
  The next pull request stores app scopes in that column, and SQLite cannot widen a check
  without rebuilding the table, which would ship as a second migration before any app had
  adopted the first. The store refuses a scope it does not know when it writes a key, and a key
  whose stored scope is unknown authenticates nothing. The first app's own table keeps its
  check until it adopts app scopes.
- **`/server` is middleware, not an app.** It exports `hostCheck`, `frameAncestorsNone`,
  `bodyLimitOf` and `errorBody`, and its module documents the order: request log, frame policy,
  `/healthz`, Host check, body limits, `useAuth`, then the app's routes. `/healthz` and the
  request log stay with the app, which knows when its database is ready and where its lines
  go. `useAuth(app, auth)` registers the auth forms' body limit, the middleware and the auth
  routes in their order, so an app cannot put them in the wrong order relative to each other.
- **`AUTH=none` is decided by the app's entry point.** `readAuthConfig(settings, { dev })`
  accepts `none` only when `dev` is true, and under `dev` makes it the default when no master
  key is set, as the first app's Worker did. On Workers the app passes
  `import.meta.env.DEV && import.meta.env.MODE === "development"` from its Worker entry. The
  package cannot read those constants itself: it ships built, and an app's build does not
  replace them inside a dependency. The standalone target's rule (`none` only on a loopback
  `HOST`) belongs to `/runtime`, which is not extracted yet.
- **The test helpers in `/testing` use Web APIs only** (`authRequest`, `sessionCookieOf`,
  `errorCode`, `TEST_MASTER_KEY`), and import no Hono, which an app may not install. `/testing`
  as a whole stays Node-only, since `temporaryDatabase` is in it, so app-kit's workerd suite
  imports the helpers' module by path.
- **Kept from the first app, beyond the standard's text:** the `read` scope also allows
  `POST /mcp`, where the MCP server lists and runs only the read tools for it; and the paths
  that need credentials are `/api/*` and `/mcp/*`, with everything else public for the SPA's
  files. Both are the first app's behaviour, kept unchanged in this pull request.
- **Two fixes over the first app's copy, from the reviews.** `frameAncestorsNone` copies a response
  whose headers cannot change (a `Response.redirect()`, a fetched response) instead of failing
  with a 500, and rewrites each policy of a header that holds several. `readAuthConfig`
  refuses a master key with a line break, which the sign-in page's password field would drop,
  so the owner could never sign in with it.
- 2026-12-16, Axel: confirmed. The scope column is checked by length.

## D35 — App scopes, `issueKey`, the guard, the principal and last-used writes

**Date:** 2026-12-14 · **Status:** accepted-by-default

Implementation choices in the second pull request of #42's stack ([plan](plans/auth.md)),
inside the owner's decisions of 2026-12-14 on the issue.

- **A rule's path is exact, or ends in `/*`, which also matches the path without it**
  (`/peer/v1/*` allows `/peer/v1`), as Hono's routing and the module's own path classes treat
  a prefix. Paths are plain segments: no other `*`, no `.` or `..`, no `%`, no trailing `/`,
  compared with the decoded path the router matches.
- **A rule that names `GET` also allows `HEAD`**, since Hono answers `HEAD` with the `GET`
  handler; a rule that wants `HEAD` alone names it.
- **The table is checked when auth is set up, and a bad one throws** with every problem
  named: names of lowercase letters, digits and hyphens up to 64 characters (the column's
  check), none of `read`, `write` or `master`, at least one rule per scope and one method per
  rule, and no rule that reaches `/login`, `/logout` or `/access` (so `/*` is refused).
- **The paths that need credentials are `/api`, `/mcp` and the prefixes the app lists in
  `protect`, and every app-scope rule must lie inside one of them.** The protected paths are
  kept apart from the grants, so removing a scope disables its keys and never turns its paths
  public; deriving them from the rules would have. Those paths answer in JSON. `read` and
  `write` reach them by their own rules; the master key's session reaches all of them.
- **Outside those paths `c.var.principal` is set, but its scope was not checked**: on a public
  path the middleware lets every request through and still says who sent it. A handler there
  that wants a scope checks it, or the app protects the path.
- **A key with an app scope gets no sign-in link**: the Access page shows the key with Bearer
  instructions and no QR code, and `issueKey` returns `link: null`. Its status on the Access
  page is `disabled` once the app no longer has its scope; it can still be revoked.
- **`requireMaster()` is for unsafe methods.** The CSRF check covers those and the session
  cookie is `SameSite=Lax`, so a key route on `GET` could be reached from another site's link.
  The guard does not refuse `GET` itself; the doc comment and the standard say so.
- **A key whose stored scope the app no longer has authenticates nothing**, and the store
  refuses to write a scope the app does not have.
- **`useAuth` does not check the app's `AuthEnv` against the auth's scope union.** Apps type
  their Hono app with `AuthEnv<S>` from the same `S`; a second declaration that drifts is a
  type error in the app's own handlers at worst, not a hole, since the store refuses unknown
  scopes at runtime.
- **`issueKey` and `revokeKey` are functions over the `Auth` that `createAuth` returns**, and
  `issueKey`'s result carries the sign-in link with the key in the fragment, as the Access
  page shows it. Nothing stores or logs the key.
- **`requireMaster()` fails closed:** no credentials get 401; a Bearer key of any scope, a
  session opened with an issued key, and a request with no principal at all (auth off, or the
  guard used before `useAuth`) get 403. Under `AUTH=none` there is no master key and no store,
  so key management cannot run anyway.
- **"The principal is passed to handlers" is `c.var.principal`**, as the first app already set it,
  now typed with the app's scope union through `AuthEnv<S>`, `Auth<S>` and `Principal<S>`. A
  wrapper that passed it as an argument would duplicate what Hono's context already carries.
- **Last-used writes:** the first app already wrote `last_used_at` at most once a minute, through a
  conditional update that ran on every Bearer request. The Bearer path now skips the statement
  when the row it just read shows a use within the minute; the conditional update stays for
  the race between two requests. Sessions already skipped theirs.
- 2026-12-16, Axel: confirmed. `createAuth({ protect })` stays.

## D36 — Fixes to `/auth` after its local reviews

**Date:** 2026-12-16 · **Status:** accepted-by-default

Choices in the fixes for the smaller findings the local reviews of D34 and D35 left.

- **`createAuth` applies `readAuthConfig`'s master-key check and throws a `RangeError`** naming
  `MASTER_KEY`, with the same message, for a key with a line break or one whose sign-in form
  body exceeds `AUTH_FORM_LIMIT`. Such a key could never be signed in with. The check is not
  exported from `/auth`: `readAuthConfig` is the way to ask for it without throwing.
- **`AuthStore` gains `countInactive()`**, the keys and sessions `deleteInactive` would delete,
  for the Access page. `listSessions` keeps showing only the current master key's sessions, so
  the page could not see a master session left by an earlier master key. The member is
  additive; no existing signature changes.
- **A scope table of the wrong shape is a problem, not a `TypeError`**: a scope that is not a
  list, a rule whose `methods` is not an array or whose `path` is not a string. The table is
  data and may come from outside TypeScript.

## D37 — No private repository names or machine details in tracked files

**Date:** 2026-12-16 · **Status:** accepted-by-default (the naming is the owner's decision)

The repository is public, and its text named both private apps and, through the `Active:`
rule, asked agents to write the machine they ran on into a plan.

- **The private apps are "the first app" and "the second app".** The first app is the source
  of the first release; the second is the other private app. A sentence that needs a path
  says "a sibling checkout of the first app" or drops the path. The names stay in git history
  and in old pull requests: nothing is rewritten.
- **The `Active:` line names the agent only** (`Active: Claude Code.`), or `Active: none.`:
  never a machine, a folder or a session. The rule is in the shared block, so it reaches every
  app with the next release.
- **A test guards it.** `tests/private-details.test.ts` reads every tracked path, and each
  tracked file as staged and as in the working tree, and fails on a listed private name or on
  a home path (`/home/<user>`, `/Users/<user>`). The staged copy is what the next commit
  publishes; the working copy is what the developer sees.
  The names are listed once, in that file, as SHA-256 hashes of the lower-cased name, compared
  with the hash of each lower-cased run of letters and digits. That keeps the guard from
  spelling the names, which a plain list or a regular expression would. A hash of a short word
  only hides it from a reader; anyone who guesses the name can check it. Words joined to the
  name without a separator are not caught.
- **No exceptions.** Test fixtures use synthetic app names, so the guard excuses no file and
  no line. A fixture that needs an app name makes one up.
- **Not a pre-commit hook.** The test runs in `verify`, before every commit and in CI, which is
  where the repository's other guards live.

## D38 — `check-migrations`: the default base, `IN` lists and nullable keys

**Date:** 2026-12-22 · **Status:** accepted-by-default

Issue #45, items 2 to 4 ([plan](plans/v0.4.0.md)).

- **Without `--base`, the base is the merge-base of `HEAD` and `refs/remotes/origin/main`.** The
  merge-base rather than `origin/main` itself, so a migration merged since the branch started is
  not reported as removed. CI still compares with the pull request's current base.
- **No default base is not a failure.** Outside a git repository, without an `origin/main`, with
  no common commit (a shallow clone), or with a folder outside the repository, the history rule
  is skipped, as it was before, and the output says why. An explicit `--base` that cannot be read
  is still refused.
- **`--squash` and `APP_KIT_MIGRATIONS_SQUASH=1` apply to the default base too.** Without that, a
  squash branch could not pass its own `verify` locally. With no base at all they are refused.
- **A value from an `IN` list is tried last**, after the generated rows of D26, so a table that
  already took one is seeded as before. Only plain string and number literals count. The insert
  decides whether the value was right: the check's own expression is not interpreted.
- **A primary key that can hold NULL is a warning, not a problem.** Drizzle Kit 1.0 writes a
  text key without `NOT NULL` even with `.notNull()`, so every app's applied migrations have
  them, app-kit's `migrations/auth/` too, and an applied migration cannot be edited. As a
  problem, the rule would fail unchanged histories. It reads the schema after the last
  migration, so a later rebuild with `NOT NULL` clears it.
- **The rule covers any key SQLite lets hold NULL**, not only text and blob ones: SQLite reports
  that itself, and a composite or `INT` key has the same hole. An `INTEGER PRIMARY KEY`, a
  `STRICT` table and a `WITHOUT ROWID` table do not.
- **Adoption reports the same difference and does not refuse it.** Kit 0.x wrote `NOT NULL` on
  those keys, so `describeSchema` comparing it would refuse every file from before a squash onto
  a Kit 1.0 baseline. The adoption returns it instead: `keyDifferences` from `adoptBaseline`,
  `warnings` from `openDatabase`.

## D39 — `/sqlite/node`: limits, `synchronous`, vanished and locked files, reading batches

**Date:** 2026-12-22 · **Status:** accepted-by-default

Issue #47 ([plan](plans/v0.4.0.md)). The option names and defaults are the issue's.

- **`D1_LIMITS` holds the three limits the issue names**: `variableNumber`, `sqlLength` and
  `length`, in `node:sqlite`'s names, with Cloudflare's decimal figures. D1 documents more that
  SQLite could enforce (columns, terms in a compound `SELECT`, `LIKE` pattern length); each one
  added later can fail an app's tests, so it is a change of its own.
- **`openDatabase` sets the limits after the migrations.** They are the returned connection's.
  A file that already holds a larger value must still open and migrate, and `check-migrations`
  holds the migrations to D1's statement size.
- **`temporaryDatabase` opts out with `limits: {}`**, rather than with a second flag.
- **`synchronous` leaves out `off`**, which can corrupt a file on power loss. WAL keeps `normal`.
- **A file that must exist is opened with `mode=rw` in a `file:` URL**, which the pinned Node's
  `node:sqlite` accepts. That closes the gap between the check and the open, where checking
  again would only narrow it. It covers the inspection, the copy, and the writing connection of
  a caller with `create: false`. With `create: true`, a file that goes away after the inspection
  is still created, as the caller asked.
- **A file that went away is refused as `absent`**, with either `create`, when the inspection
  finds it gone: something else is moving the database, and an empty one in its place would hide
  it. `beforeInspecting` is the seam the test uses, beside `beforeMigrating`.
- **`locked` covers every `SQLITE_BUSY` before the migrations start**, not only the journal
  switch: a file locked during the inspection was reported as `unreadable`, which sends the
  reader to the wrong setting. Once migrations run, the error is thrown as before, since some of
  them may be in. The refusal says no migration was applied rather than that nothing changed: a
  file adopted just before the switch keeps its `d1_migrations` row, and the next open goes on
  from there.
- **A retry reuses an earlier copy only when the file still holds the same.** `locked` asks for
  another open, and what was written in between was missing from the reused copy (D25). The new
  copy is taken and compared with the earlier one byte by byte, and dropped when they are equal, so
  a crash loop still leaves one. Deleting the copy on a refusal was rejected: another process
  opening the file may have reported it as its own.
- **A file system that cannot do WAL is not `locked`.** SQLite then answers with another mode
  and no error, and closing other connections would not help, so that still throws.
- **A batch only reads when every statement starts with `SELECT`**, or with a `WITH` clause that
  leads to one. Anything else, a `PRAGMA` or a leading comment included, takes the write lock as
  before. A `SELECT` that did write, through a function an app registers, would take the lock at
  that point instead of at the start.

## D41 — A repository declares its automated review in one line

**Date:** 2026-12-22 · **Status:** accepted-by-default (that such a review may run is the owner's
decision)

Supersedes D7. The shared block said that no automated reviewer runs on pull requests, which is
no longer true everywhere it is synced to. An agent that followed it would not ask for a review
its repository has.

- **The declaration is one line**, `Automated review: <reviewer>. Request with <how>.`, in the
  repository's own instructions or in those of the workspace it is checked out in. The block
  gives the form and what to do with it; it names no reviewer, since it is the same in every app.
- **No line means no automated review**, as under D7. An app that adds none works as before, and
  an agent does not go looking for a reviewer, or ask one that is not set up.
- **It comes after the agent's own pass and the fresh-context review** (D8), and replaces
  neither. Its findings are handled like any review thread, so `scripts/pr-reviews.ts` and the
  stack summary stay as they are.
- **The agent waits for the answer before it hands over.** The script lists threads only, so it
  prints the same for a review that has not come yet as for one without findings. The wait ends
  after 30 minutes, so a reviewer that is down does not block the handover.
- **Not a value in `app-kit.json`.** Sync could write the reviewer into the block, but a
  workspace that holds several repositories declares it once, outside all of them.
