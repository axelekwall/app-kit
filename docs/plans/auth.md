# `/auth` on Hono 5

Issue #42, with the owner's decisions of 2026-12-14 in its two comments: `/auth` is built from
the first app's copy, on Hono 5, with the API the waiting apps need (wowget's admin, the second app's
hosted mode). Mounting under a path prefix (#18), an HTTP endpoint for creating keys, swapping
the first app onto `/auth`, the release and peer alignment (#58) are out of scope.

**Done when** both pull requests are open with CI green, their reviews answered, and the
release can follow as its own pull request.

## Stack

| # | Pull request | Done when |
|---|---|---|
| 1 | The extraction: `/auth` from the first app's `src/auth` on Hono 5, behaviour unchanged; `/server` as far as `/auth` needs it; the tables as a shipped migration; test helpers in `/testing` | The first app's auth tests, carried over with only import paths and the Hono 5 changes they need, pass on workerd against D1 and on Node; `vp run verify:full` passes |
| 2 | The additions: app scopes as a table of rules, `issueKey` and `revokeKey` with a guard that requires a master session, the principal passed to handlers, throttled last-used writes; the standard and the CHANGELOG's Upgrade notes | Their tests pass on both targets; the docs say what the first app, wowget and the second app do to adopt it |

### PR 1 steps

1. Hono 5.0.3 as an exact, optional peer and a dev dependency; `uqr` for the QR code.
2. `src/auth/` from the first app: crypto, cookie, scopes, authorize, middleware, store, routes and
   the pages, with the app's name in place of the first app's (key prefix, Bearer realm, titles).
3. `migrations/auth/<timestamp>_auth/migration.sql`, held by `check-migrations` in `verify`.
4. `src/server/`: the Host check, the frame policy, body limits and their order.
5. `readAuthConfig`, the `AUTH=none` rule with `dev` passed by the app's Worker entry.
6. The tests as one suite run on Node and on workerd from the shipped SQL, and the consumer
   fixture running `/auth` from the built package.

### Tests carried over

From the first app's `origin/main` (`0fb50aa`). Every test is kept unless listed as dropped.

- `src/auth/store.test.ts` → `tests/auth/store.ts`: imports; `setup` takes the suite's
  database and the key prefix `test_`; `mintKey` and `looksLikeIssuedKey` take the prefix;
  rows are read with `SELECT *`, since the Drizzle tables are no longer exported (D34), so
  `row.userAgent` reads `row.user_agent`; `<app>_not-a-key` is `test_not-a-key`.
- `src/auth/middleware.test.ts` → `tests/auth/middleware.ts`: imports; `<app>_unknown` is
  `test_unknown`; the SPA test serves the fixture app's shell instead of the first app's
  `staticFiles`.
- `src/auth/routes.test.ts` → `tests/auth/routes.ts`: imports; the key pattern and
  `<app>_nope` use `test_`.
- `tests/auth-flow.test.ts` → `tests/auth/flow.ts`: in process, two apps over one database in
  place of two server processes, since `/runtime` is out of scope. The writer key's id is
  matched within its own row: in process both keys share a timestamp, so their order ties.
- `src/server/app.test.ts` → `src/server/middleware.test.ts`: the Host check and framing tests,
  against a minimal app in the documented order. Dropped: `/healthz` readiness, the request-log
  line and the JSON 404, which belong to the app's own composition, not to `/server`.
- `src/runtime/worker/worker.workerd.test.ts` → `src/auth/config.test.ts`: the auth refusals
  (`AUTH=none` outside the dev server, keys when a master key is set under it, none otherwise),
  as tests of `readAuthConfig`, with the master-key checks from `src/runtime/config.test.ts`.
  Dropped: the Worker, Static Assets and MCP tests, which need the first app's Worker.

## Progress log

Active: none.

- 2026-12-14: PR 1, the extraction. Hono 5 needed no change to the code's behaviour: `csrf()`
  still throws a 403 `HTTPException` for a cross-site form, and the cookie helpers' `host`
  prefix is unchanged. The pages carry explicit return types for `isolatedDeclarations`, as
  `HtmlEscapedString`, since the `JSX` that `hono/jsx` 5.0.3 exports has no `Element`. The
  ported crypto gives the first app's fingerprint and hashes byte for byte for the same master
  key. The reviews (local Codex, a fresh-context subagent) found nothing in the port itself;
  three fixes over the first app's copy came from them (D34). Next: PR 2, the additions.
- 2026-12-14: PR 2, the additions (D35): app scopes as a table of rules, `issueKey`,
  `revokeKey` and `requireMaster()`, the principal typed with the app's scopes, last-used
  writes skipped within the minute. Their tests run in the same suite on Node and workerd; the
  scope table's checks are unit tests. The CHANGELOG's Upgrade section says what the first app,
  wowget's admin and the second app do to adopt it. The reviews changed the design in one place:
  the paths needing credentials are `/api`, `/mcp` and the app's `protect` prefixes, kept
  apart from the grants, so removing a scope cannot make a path public. Bearer-only keys get
  no sign-in link and show as `disabled` once their scope is gone (D35).
- 2026-12-14: handover. #60 and #61 open, CI and reviews in the stack summary on #61. Next:
  the owner merges the stack bottom-up, then a release pull request; then the first app swaps its
  copy for the import (CHANGELOG, Upgrade).
- 2026-12-16: rebased onto `main` after #59 (vite-plus 1.10.0), which took D33. The auth
  entries are now D34 (#60) and D35 (#61). The owner confirmed four points on the pull
  requests: the renumbering, the scope column checked by length (D34), `createAuth({ protect })`
  (D35), and a `read` key may POST `/mcp`. Next: the owner merges the stack bottom-up, then a
  release pull request.
