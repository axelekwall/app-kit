/** @jsxImportSource hono/jsx */

/**
 * The auth module's own routes: sign-in, sign-out and the Access page. The
 * middleware has already decided who may reach each one (`authorize.ts`):
 * `/login` anyone, `/logout` any session, `/access` the master key's session.
 *
 * Every page is `no-store`: one of them shows a new key, and none of them
 * should be served from a cache after signing out. Actions answer with a 303
 * back to the page, except creating a key, whose response is the only place
 * the key is ever shown.
 */

import { type Context, Hono } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"

import { clearSessionCookie, readSessionCookie, setSessionCookie } from "./cookie.ts"
import type { AuthEnv } from "./middleware.ts"
import { AccessPage, type AccessPageProps, EXPIRY_CHOICES } from "./pages/access.tsx"
import { renderPage } from "./pages/layout.tsx"
import { SignInPage } from "./pages/sign-in.tsx"
import type { ScopeSet } from "./scopes.ts"
import type { AuthStore } from "./store.ts"

export interface AuthRoutesOptions {
  readonly store: AuthStore
  readonly publicUrl: URL
  readonly now: () => Date
  /** The app's name as its pages show it. */
  readonly title: string
  readonly scopes: ScopeSet
}

const DAY_MS = 24 * 60 * 60 * 1000

function field(body: Record<string, unknown>, name: string): string {
  const value = body[name]
  return typeof value === "string" ? value : ""
}

export function authRoutes({
  store,
  publicUrl,
  now,
  title,
  scopes,
}: AuthRoutesOptions): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>()

  // Mounted at the root, so a path-less `use` would reach every route in the app.
  for (const path of ["/login", "/logout", "/access", "/access/*"]) {
    routes.use(path, async (c, next) => {
      await next()
      c.header("Cache-Control", "no-store")
    })
  }

  routes.get("/login", async (c) =>
    c.html(
      await renderPage(<SignInPage app={title} signedInAs={c.get("principal")?.name ?? null} />),
    ),
  )

  routes.post("/login", async (c) => {
    // The master key is used exactly as configured, whitespace included; a
    // pasted issued key may bring a stray space or newline, so it is tried trimmed.
    const key = field(await c.req.parseBody(), "key")
    const userAgent = c.req.header("user-agent") ?? ""
    const opened =
      key === ""
        ? null
        : ((await store.openSession(key, userAgent)) ??
          (key.trim() !== key && key.trim() !== ""
            ? await store.openSession(key.trim(), userAgent)
            : null))
    if (opened === null) {
      return c.html(
        await renderPage(
          <SignInPage app={title} error="That key is not valid. Check it and try again." />,
        ),
        401,
      )
    }
    // Signing in again replaces this browser's earlier session rather than orphaning it.
    const previous = readSessionCookie(c)
    if (previous !== undefined) await store.closeSession(previous)
    setSessionCookie(c, opened.secret, opened.expiresAt, now())
    return c.redirect(opened.principal.keyId === null ? "/access" : "/", 303)
  })

  routes.post("/logout", async (c) => {
    const secret = readSessionCookie(c)
    if (secret !== undefined) await store.closeSession(secret)
    clearSessionCookie(c)
    return c.redirect("/login", 303)
  })

  const showAccess = async (
    c: Context<AuthEnv>,
    extra: Pick<AccessPageProps, "created" | "problem"> = {},
    status: ContentfulStatusCode = 200,
  ) => {
    const [keys, sessions, inactive] = await Promise.all([
      store.listKeys(),
      store.listSessions(),
      store.countInactive(),
    ])
    const currentSessionId = c.get("principal")?.sessionId ?? null
    const page = (
      <AccessPage
        app={title}
        scopes={scopes.names
          .filter((name) => !scopes.opensSession(name))
          .map((name) => ({ name, rules: scopes.describe(name) }))}
        keys={keys}
        sessions={sessions}
        inactive={inactive}
        currentSessionId={currentSessionId}
        {...extra}
      />
    )
    return c.html(await renderPage(page), status)
  }

  routes.get("/access", (c) => showAccess(c))

  routes.post("/access/keys", async (c) => {
    const body = await c.req.parseBody()
    const name = field(body, "name")
    const scope = field(body, "scope")
    const expiry = EXPIRY_CHOICES.find((choice) => choice.value === field(body, "expires"))
    if (!scopes.has(scope) || expiry === undefined) {
      return showAccess(c, { problem: "Choose a scope and an expiry from the lists." }, 400)
    }
    const created = await store.createKey({
      name,
      scope,
      expiresAt: expiry.days === null ? null : new Date(now().getTime() + expiry.days * DAY_MS),
    })
    if (!created.ok) return showAccess(c, { problem: created.problem }, 400)
    const link = scopes.opensSession(scope) ? `${publicUrl.origin}/login#key=${created.key}` : null
    return showAccess(c, { created: { name: name.trim(), key: created.key, link } }, 201)
  })

  routes.post("/access/keys/:id/revoke", async (c) => {
    await store.revokeKey(c.req.param("id"))
    return c.redirect("/access", 303)
  })

  routes.post("/access/inactive/delete", async (c) => {
    await store.deleteInactive()
    return c.redirect("/access", 303)
  })

  routes.post("/access/sessions/:id/end", async (c) => {
    await store.endSession(c.req.param("id"))
    return c.redirect("/access", 303)
  })

  return routes
}
