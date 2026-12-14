/**
 * An app behind `/auth` for its tests, composed as the `/server` order says: a
 * request log, the frame policy, `/healthz`, the Host check, the auth module,
 * then the app's routes (`/api/status`, `/api/session`, an `/api` POST that
 * does not exist, and a SPA shell for every other GET). The clock is one the
 * test moves.
 */

import { Hono } from "hono"

import {
  type AuthEnv,
  type AppScopes,
  type AuthStore,
  type CreateKeyResult,
  createAuth,
  issueKey,
  type OpenedSession,
  requireMaster,
  revokeKey,
  useAuth,
} from "../../src/auth/index.ts"
import { errorBody, frameAncestorsNone, hostCheck } from "../../src/server/index.ts"
import type { AppDatabase } from "../../src/sqlite/index.ts"
import { authRequest, type Send, TEST_MASTER_KEY } from "../../src/testing/auth.ts"

export const MASTER: string = TEST_MASTER_KEY
export const ROTATED = "rotated-master-key-for-tests-0123456789"
export const PUBLIC: URL = new URL("https://app.example.test")
/** The app's name: issued keys start with `test_`. */
export const APP = "test"

export type TestScope = "peer" | "hook" | "keys"

/** The app's own scopes, when a test asks for them. */
export const SCOPES: AppScopes<TestScope> = {
  peer: [{ methods: ["GET"], path: "/peer/v1/*" }],
  hook: [
    { methods: ["POST"], path: "/hooks/release" },
    { methods: ["GET"], path: "/api/releases/*" },
  ],
  // Reaches the app's key route, so the guard is what refuses it.
  keys: [{ methods: ["POST"], path: "/api/keys" }],
}

/** The prefixes outside `/api` that the app's scopes need protected. */
export const PROTECT: readonly string[] = ["/peer", "/hooks"]

export interface AuthTestApp {
  readonly app: Hono<AuthEnv>
  readonly store: AuthStore
  /** The app's clock, in milliseconds; move it forward to let time pass. */
  readonly clock: { now: number }
  /** Issues a key with `scope`, as the Access page would. */
  readonly key: (
    scope: "read" | "write",
    name?: string,
  ) => Promise<Extract<CreateKeyResult, { ok: true }>>
  /** Opens a session with `secret`, as signing in would. */
  readonly session: (secret: string) => Promise<OpenedSession>
}

export async function authTestApp(
  db: AppDatabase,
  options: {
    master?: string
    log?: (line: string) => void
    shell?: boolean
    /** Gives the app `SCOPES`, and the routes they and `requireMaster` guard. */
    scopes?: boolean
  } = {},
): Promise<AuthTestApp> {
  const clock = { now: Date.parse("2026-10-21T12:00:00Z") }
  const now = () => new Date(clock.now)
  const auth = await createAuth({
    db,
    masterKey: options.master ?? MASTER,
    publicUrl: PUBLIC,
    app: APP,
    title: "Test App",
    now,
    ...(options.scopes === true ? { scopes: SCOPES, protect: PROTECT } : {}),
  })
  const store = auth.store
  const log = options.log ?? (() => {})

  const app = new Hono<AuthEnv>()
  app.use(async (c, next) => {
    await next()
    log(`${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status} 0ms`)
  })
  app.use(frameAncestorsNone())
  app.get("/healthz", (c) => c.text("ok"))
  app.use(hostCheck({ publicUrl: PUBLIC, allowLoopback: false }))
  useAuth(app, auth)
  if (options.scopes === true) {
    const scoped = app as unknown as Hono<AuthEnv<TestScope>>
    scoped.get("/peer/v1/status", (c) => c.json({ scope: c.var.principal?.scope ?? null }))
    scoped.get("/peer/v1", (c) => c.json({ peer: true }))
    scoped.on(["GET", "POST"], "/hooks/release", (c) => c.json({ released: true }))
    scoped.get("/api/releases/latest", (c) => c.json({ latest: true }))
    // Key management in the app's own routes, behind the guard.
    scoped.post("/api/keys", requireMaster(), async (c) => {
      const body = await c.req.parseBody()
      const text = (name: string) => (typeof body[name] === "string" ? body[name] : "")
      // The store refuses a scope the app does not have; the cast only spares a parse here.
      const scope = text("scope") as "read" | "write" | TestScope
      const issued = await issueKey(auth, { name: text("name"), scope, expiresAt: null })
      return issued.ok ? c.json(issued, 201) : c.json({ problem: issued.problem }, 400)
    })
    scoped.post("/api/keys/:id/revoke", requireMaster(), async (c) =>
      c.json({ revoked: await revokeKey(auth, c.req.param("id")) }),
    )
  }
  app.get("/api/status", (c) => c.json({ status: "ok" as const, auth: "keys" }))
  app.get("/api/session", (c) => {
    const principal = c.get("principal")
    return c.json(
      principal === undefined || principal === null
        ? { auth: "keys", name: null, scope: null, master: false }
        : {
            auth: "keys",
            name: principal.name,
            scope: principal.scope,
            master: principal.keyId === null && principal.sessionId !== null,
          },
    )
  })
  if (options.shell === true) {
    app.get("*", (c) => c.html("<!doctype html>"))
  }
  app.notFound((c) => c.json(errorBody("not-found", "No such route."), 404))

  const key = async (scope: "read" | "write", name = `${scope}-key`) => {
    const created = await store.createKey({ name, scope, expiresAt: null })
    if (!created.ok) throw new Error(created.problem)
    return created
  }
  const session = async (secret: string) => {
    const opened = await store.openSession(secret, "test")
    if (opened === null) throw new Error("the key did not open a session")
    return opened
  }
  return { app, store, clock, key, session }
}

/** A request to the public URL. A form body is sent as a same-origin browser would. */
export function request(path: string, send: Send = {}): Request {
  return authRequest(PUBLIC, path, send)
}
