# app-kit

The shared base for the owner's small personal apps: infrastructure code, configuration bases,
the reusable CI workflow, and the agent workflow that `app-kit sync` writes into each app.
Apps pin an exact release's tarball. The apps are two private apps (the first app and the second
app) and wowget's admin, usually checked out beside this repository (`../wowget`).

Read these when the task calls for them:

- `docs/app-standard.md`: the app standard this package implements.
- `docs/plan.md`: what is shared and how, the package's exports, sync, releases, and the order
  of work.
- `docs/plans/`: the plan for the current phase, with its progress log.
- `docs/decisions.md`: why each contested choice was made.
- A sibling checkout of the first app, where there is one: the source of the first release. Its
  code and tests are copied from there; read it, but change it only through a pull request in
  that repository.
- `../wowget/service`: the reference for the Workers toolchain and CI. Read it; change it only
  through a pull request there.

## This repository is public

Commit nothing private: no secrets, no tailnet, host or machine names, no local paths, no names
of private repositories, no details of the homelab, and nothing from the apps' data. The
private apps are "the first app" and "the second app" here. Code and docs describe the shared
standard only. `tests/private-details.test.ts` fails on a private name or a home path in a
tracked file (D37).

## Commands

```
vp run setup             idempotent bootstrap: install, and activate the pre-push hook
vp run verify            vp check (format, lint, types) + tests + check-migrations on the
                         fixture and auth migrations (against the base, in CI). The fast gate.
vp run verify:full       the full gate, what CI runs: verify, the build, and the built package
                         installed into a fixture app and run on Node
vp run check             format, lint and type checks, reporting only
vp run check:fix         apply formatting and lint fixes
vp run test              tests only
vp run build             vp pack: the command and exports as JavaScript in dist/
vp run kit:sync          app-kit sync on this repository: rewrite the shared blocks and managed
                         files from its own copies (a no-op unless app-kit.json changed)
```

A test holds this block and `package.json` together. Node is pinned in `.node-version` (what CI
installs), `engines` (its major) and `mise.toml`, and pnpm in `packageManager` and `mise.toml`;
`tests/toolchain.test.ts` holds them equal. Run commands on the pinned Node: if `node --version`
does not match `.node-version` (an agent's shell often skips mise's activation), run them
through `mise exec -- vp …`. `vp` is Vite+'s global command, installed once per machine; it
hands over to the project's own Vite+ once `vp run setup` has installed it.

The shared agent workflow is app-kit's own `template:agent-workflow` blocks in `AGENTS.md` and
`CLAUDE.md` and its managed files (D3), listed in the block's first section. Editing one here
changes it for every app at the next release. `app-kit sync` (`src/cli/`) writes them into an
app; `app-kit.json` holds the app's values, and `tests/app-kit.test.ts` fails on drift. When
`app-kit.json` has `ci` values, sync also writes the app's workflow (`.github/workflows/ci.yml`
for an app at the root), which calls the reusable workflow `.github/workflows/worker.yml` at the
package's tag.

CI (`.github/workflows/ci.yml`) runs `verify:full` in a job named `verify`, the check branch
protection on `main` requires, and runs `worker.yml` from the same commit with the deploy and
image jobs off.

## Rules

- pnpm and Vite+ only: never npm, npx, yarn or Bun. No native modules in the package's own
  dependencies; the toolchain's are fine.
- TypeScript source. Shared code uses Web APIs, so it runs on Workers and on Node. Node APIs
  are allowed only in the Node entry points, the `testing` export and the `app-kit` command.
- Exact versions for every dependency. Hono, Drizzle and Zod are peer dependencies.
- A change that apps must act on is listed under "Upgrade" in `CHANGELOG.md` for its release.
- A release is a pull request that bumps `version` in `package.json` and adds its section to
  `CHANGELOG.md`. When it is merged, `.github/workflows/release.yml` runs the full gate and
  creates the GitHub release `v<version>` with the packed package attached, which apps install
  by its URL. Agents never create or push tags or releases.

<!--
  template:agent-workflow begin
  Everything from here to "template:agent-workflow end" is written by `app-kit sync` from the
  @axelekwall/app-kit package, and a test fails when it drifts. Change it in the app-kit
  repository. App-specific rules go in the sections above.
-->

## The shared workflow

This block and the one in `CLAUDE.md` come from `@axelekwall/app-kit`
(`github.com/axelekwall/app-kit`), a dev dependency pinned to a release, with its managed files. At
the repository root: `.githooks/pre-push`, `scripts/pr-reviews.ts`, `.claude/settings.json`, and
a workflow for each app whose `app-kit.json` has `ci` values (`.github/workflows/ci.yml` for an
app at the root, `<app>.yml` for one in a directory). In each app's directory, the one holding its
`app-kit.json`: `tests/agents-commands.test.ts`, `tests/toolchain.test.ts` and
`tests/app-kit.test.ts`. `vp run kit:sync` writes them for every app in the repository, and
`tests/app-kit.test.ts` fails when one drifts: change them in app-kit, never here. `app-kit.json`
holds each app's own values: the permission entries it adds to the shared list, and the inputs
of the reusable CI workflow. An app in a directory keeps its command block in an `AGENTS.md`
there, with a `CLAUDE.md` beside it holding `@AGENTS.md`. To upgrade, bump the tag in every app,
run `pnpm install` in each and `vp run kit:sync` in any one, and follow the release's upgrade
notes in app-kit's `CHANGELOG.md`. In the app-kit repository
itself these are its own files, and `kit:sync` rewrites them from those.

## Working agreement

Agreed with the owner. It applies to every agent working here.

**Allowed without asking:** create branches, commit, push feature branches you created
(rebase and `--force-with-lease` on them is fine), open and update stacked pull requests, post
and reply to comments on pull requests you created, add non-native npm dependencies, make
implementation decisions.

**Log decisions.** An implementation decision a later reader could question goes into the
decision log, in its format, and is listed in the stack summary. The log is
`docs/decisions.md`, with a new entry under the next free D-number and status
`accepted-by-default`, unless the sections above name another log, numbering or format.

**Stop and report back, without proceeding, for:**

- a major decision: contradicting the spec or the decision log; changing anything expensive to
  migrate (record shapes, identifiers, data formats, the auth model); a heavy or unusual
  dependency; anything security-relevant beyond what the app template specifies;
- anything outside this repository (other repositories, dotfiles, global configuration).
  Reading is fine;
- external settings: repository settings on the forge, branch protection, secrets, Actions
  permissions, password managers, network and DNS providers;
- irreversible actions: merging any pull request, pushing to `main`, force-pushing branches you
  did not create, deleting branches or tags, publishing anything. **Never run `gh pr merge`.**
  The owner merges stacks.

**Signing.** Commits are signed. If signing fails, try once more, then commit with
`git -c commit.gpgsign=false commit …` and keep going. Record which commits are unsigned in the
stack summary.

**Messages.** Conventional commits, ending with a `Co-Authored-By:` line for the agent. Pull
request descriptions: short bullets of what changed and why, including the plan section the
change implements and, for a change with a UI, one bullet on what the browser check covered;
then "Decisions" if any. No test plan section, and no references to local, untracked files.

**No agent-specific guard.** These rules bind every agent (Claude Code, Codex, agy) as written.
Where the forge allows it, the owner protects `main`: a change needs a pull request with passing
CI, and force pushes and deletion are refused. Where it does not, the rule rests on this
agreement, and the pre-push hook only catches mistakes. Per-tool permission lists, such as
`.claude/settings.json`, spare prompts for routine commands and refuse a few irreversible forms
of them; they match command text, so they catch slips rather than enforce the agreement, and
changing them is a configuration change that needs the owner's approval.

## Stacks and handover

Work arrives as stacks of pull requests: each targets the branch of the one below it, the
first targets `main`. One logical change per pull request.

**One worktree per stack**, created from an up-to-date `origin/main` for a new stack, or from
its top branch when resuming one. Run `vp run setup`, then `vp run verify`, before changing
anything. A worktree inside the repository, as Claude Code's
native ones are, needs its own `vp run setup` even though commands seem to work without it:
Node walks up to the parent checkout's `node_modules` and runs on another checkout's
dependencies. Each pull request's branch starts from the one below it.

For each pull request: implement → the browser check, for a change with a UI, or `curl`
against the running dev server for one with an HTTP surface → `vp run verify:full` → review
your own diff (correctness, the app contract, the rules above) → a fresh-context review →
`vp run verify:full` again if the reviews changed anything → commit → push → open the pull
request → the automated review, where one is declared → update the plan's progress log. Run
`vp run verify` before every commit, and commit nothing that is red.

**The fresh-context review.** After your own pass, hand the change's diff against the branch
below (`main` for the first pull request) to a reviewer with a fresh context: a subagent, or a
new session of any agent, which only reads. Give it the diff, the plan section the change
implements and the rules to check it against, but not your own conclusions: a reviewer handed
your reading of the change tends to confirm it. Ask for ranked findings, each with file, line
and consequence. Fix the valid ones in the pull request they belong to, and answer the rest
with a one-line reason.

**The automated review**, where there is one. The repository's own instructions, outside this
block, or those of the workspace it is checked out in, declare it in one line of this form:
`Automated review: <reviewer>. Request with <how>.` With such a line, ask the reviewer as it
says, on each pull request, once the findings of your own pass and the fresh-context review are
fixed or answered. Wait for its answer before handing over, up to 30 minutes for each request;
after that, hand over and say in the stack summary that no answer came. Read the answer on the
pull request, since not every reviewer leaves threads, and handle its findings like any review
thread. Ask again only after a push that changes behaviour. Those instructions win where they say
otherwise, and the repository's line wins over the workspace's. Without such a line, no automated
reviewer runs: ask for none, and your own pass and the fresh-context review are the only reviews
before the owner's. Either way, make both real passes, not skims.

Before handing over, run `node scripts/pr-reviews.ts` across the stack: fix valid findings in the
pull request they belong to (restack with rebase and `--force-with-lease`), and answer invalid
ones with a one-line reason. `node scripts/pr-reviews.ts [<pr>…] [--all] [--json]` lists
unresolved review threads for the named pull requests, or for every open one;
`node scripts/pr-reviews.ts reply <thread-id> <body>` answers one.

**The browser check.** Run the change in a browser against the worktree's own dev server and
database (seeded where the repository can seed one), never another checkout's: at 1280 and 390
pixels wide, in light and dark, and along the keyboard path through every new control. Use the
browser tool the sections above name, or `playwright-cli` where they name none, in a session of
its own that you close afterwards.

When the stack is ready, post a **stack summary** comment on its top pull request: what it
covers, how it was verified, the decisions logged, every review finding (your own pass, the
fresh-context review and any review thread) and how each was handled, unsigned commits, and
the merge order.

**Merging a stack.** The owner merges bottom-up with squash merges. A squash merge leaves the
branches above it holding the merged commits under their old hashes, so replay them onto
`main` before the next is merged or built on. From the stack's top branch, run
`git rebase --onto origin/main <old tip> --update-refs`, where `<old tip>` is the merged pull
request's last commit (`gh pr view <number> --json headRefOid -q .headRefOid`, which survives
the deleted branch). `--update-refs` moves every branch in between. Push each moved branch
with `--force-with-lease`, and retarget the lowest open pull request to `main`. A stack
created as GitHub stacked pull requests (`gh stack`) merges in one action instead: merging its
top pull request merges every pull request below it, through GitHub's asynchronous merge.

**One agent per stack at a time.** The plan's progress log has an `Active:` line naming only
the agent working on the stack (`Active: Claude Code.`), or `Active: none.` when nobody is:
never a machine, a folder or a session. Check it before starting; set it when you start and
clear it when you hand over.

**Session context and agent memory are not state. The repository and GitHub are.** Anything
the next agent needs goes into the plan's progress log, a decision entry, a commit or a pull
request comment.

## Resuming work

1. `git fetch --prune`, then `gh pr list` to see the open stack. With no open pull requests,
   `main` is current.
2. Check out the top branch of the stack, or `main` when nothing is open. The plan on that
   branch is the current one: the copy on `main` is stale while a stack is open. If a pull
   request of the stack was squash-merged since, replay the branches above it first (Merging a
   stack, above).
3. Read the progress log in the current plan under `docs/plans/`. Check the `Active:` line
   and take it over by updating it (one agent per stack).
4. `node scripts/pr-reviews.ts` for unanswered review threads.
5. `vp run setup`, then `vp run verify` for a green baseline.
6. Continue from the log's "Next" entry.

## Completion

A change is done when `vp run verify:full` passes and you have seen the output, not when it
looks right. When you report, show the gate's output (its summary lines), not a statement that
it passed. A pull request is done when CI says so. Say when a check failed, was skipped or was
not run.

<!-- template:agent-workflow end -->
