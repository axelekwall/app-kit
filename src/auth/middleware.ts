/**
 * Authentication, CSRF and authorization for every request after the Host
 * check (app standard, "Auth").
 *
 * 1. **Who.** An `Authorization: Bearer` header names an issued key; without
 *    one, the `__Host-session` cookie names a session. Bearer wins when both
 *    are sent, and a Bearer key that is not valid is refused rather than
 *    falling back to the cookie. A cookie that names no valid session is
 *    cleared and the request goes on unauthenticated.
 * 2. **CSRF.** Every unsafe request that is not Bearer-authenticated passes
 *    Hono's `csrf()`: a form-like body (or none) needs `Sec-Fetch-Site:
 *    same-origin` or an `Origin` equal to `PUBLIC_URL`'s. Other bodies, such
 *    as JSON, cannot be sent cross-site without a CORS preflight, which this
 *    app never grants. Bearer requests are exempt: a browser never adds that
 *    header on its own.
 * 3. **May they.** `authorize` decides from the principal, method and path.
 *
 * The path is Hono's `c.req.path`, the decoded path the router matches, so an
 * encoded path cannot reach a route under a different rule.
 */

import type { Context, MiddlewareHandler } from "hono"
import { csrf } from "hono/csrf"
import { HTTPException } from "hono/http-exception"

import { authorize, routeClass } from "./authorize.ts"
import {
  clearSessionCookie,
  readSessionCookie,
  SESSION_COOKIE,
  setSessionCookie,
} from "./cookie.ts"
import { renderForbiddenPage } from "./pages/sign-in.tsx"
import type { ScopeSet } from "./scopes.ts"
import type { AuthStore, Principal } from "./store.ts"

/**
 * What the auth module gives the app's handlers: `c.var.principal`, who the
 * request is from. Null on a public path without credentials; absent when
 * auth is off. `S` is the app's own scopes.
 */
export interface AuthVariables<S extends string = string> {
  readonly principal?: Principal<S> | null
}

export interface AuthEnv<S extends string = string> {
  Variables: AuthVariables<S>
}

export interface AuthMiddlewareOptions {
  readonly store: AuthStore
  readonly publicUrl: URL
  readonly now: () => Date
  /** The app's name: the Bearer realm. */
  readonly app: string
  /** The app's name as its pages show it. */
  readonly title: string
  readonly scopes: ScopeSet
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

function refusal(code: string, message: string) {
  return { error: { code, message } }
}

export function authMiddleware(options: AuthMiddlewareOptions): MiddlewareHandler<AuthEnv> {
  const { store, now } = options
  const challenge = `Bearer realm="${options.app}"`
  const checkCsrf = csrf({ origin: options.publicUrl.origin })

  return async (c, next) => {
    const path = c.req.path
    let principal: Principal | null = null
    let bearer = false
    /** The cookie this request's session needs: cleared, or sent again with a later expiry. */
    let renewCookie: (() => void) | null = null

    const authorization = c.req.header("authorization")
    if (authorization !== undefined) {
      const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization)
      principal = match?.[1] === undefined ? null : await store.authenticateBearer(match[1])
      if (principal === null) {
        c.header("WWW-Authenticate", challenge)
        return c.json(refusal("invalid-key", "The Bearer key is not valid."), 401)
      }
      bearer = true
    } else {
      const secret = readSessionCookie(c)
      if (secret !== undefined) {
        const found = await store.findSession(secret)
        if (found === null) renewCookie = () => clearSessionCookie(c)
        else {
          principal = found.principal
          const extendedTo = found.extendedTo
          if (extendedTo !== null) {
            renewCookie = () => setSessionCookie(c, secret, extendedTo, now())
          }
        }
      }
    }

    // Before a refusal, the cookie goes out with it. After a handler, it is added
    // to whatever response the handler made, unless the handler set the session
    // cookie itself (signing in or out).
    if (!bearer && !SAFE_METHODS.has(c.req.method)) {
      const refused = await csrfRefusal(checkCsrf, c)
      if (refused) {
        renewCookie?.()
        return c.json(
          refusal("cross-site", "This request did not come from the app's own pages."),
          403,
        )
      }
    }

    const decision = authorize(principal, c.req.method, path, options.scopes)
    // API callers get JSON; a browser on a page is sent to sign in.
    const wantsJson = routeClass(path, options.scopes) === "scoped"
    if (decision !== "allow") renewCookie?.()
    switch (decision) {
      case "unauthenticated":
        if (wantsJson) {
          c.header("WWW-Authenticate", challenge)
          return c.json(refusal("unauthenticated", "Sign in or send a Bearer key."), 401)
        }
        return c.redirect("/login", 303)
      case "forbidden":
        if (!wantsJson && principal !== null) {
          c.header("Cache-Control", "no-store")
          return c.html(await renderForbiddenPage(options.title, principal.name), 403)
        }
        return c.json(
          refusal(
            "forbidden",
            principal?.scope === null || principal?.scope === undefined
              ? "This needs a session opened with the master key."
              : `A key with the ${principal.scope} scope cannot do this.`,
          ),
          403,
        )
      case "allow":
        c.set("principal", principal)
        await next()
        if (renewCookie !== null && !setsSessionCookie(c.res)) renewCookie()
    }
  }
}

function setsSessionCookie(response: Response): boolean {
  return response.headers.getSetCookie().some((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`))
}

/** Runs Hono's `csrf()` as a check: true when it refuses the request. */
async function csrfRefusal(check: MiddlewareHandler, c: Context): Promise<boolean> {
  try {
    await check(c, async () => {})
    return false
  } catch (problem) {
    if (problem instanceof HTTPException && problem.status === 403) return true
    throw problem
  }
}
