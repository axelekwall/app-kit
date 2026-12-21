/**
 * Setting the auth module up in an app: the purpose keys, the store, and the
 * middleware and routes, registered on the app in the order they need.
 *
 * `useAuth` goes after the Host check and the app's own body limits, and
 * before the app's routes (`/server`, "Order matters"): a route registered
 * before it is not behind it.
 */

import type { Env, Hono, MiddlewareHandler } from "hono"

import { bodyLimitOf, errorBody } from "../server/middleware.ts"
import type { AppDatabase } from "../sqlite/database.ts"
import { AUTH_FORM_LIMIT, checkMasterKey } from "./config.ts"
import { deriveAuthKeys, keyPrefixOf } from "./crypto.ts"
import { authMiddleware, type AuthEnv } from "./middleware.ts"
import { authRoutes } from "./routes.tsx"
import { type AppScopes, type ScopeSet, scopeSet } from "./scopes.ts"
import { type AuthStore, createAuthStore, type NewKey } from "./store.ts"

export interface AuthOptions<S extends string = never> {
  /** The database holding the auth tables (`migrations/auth/`). */
  readonly db: AppDatabase
  /**
   * `MASTER_KEY`: at least 32 characters, one line, and short enough for the
   * sign-in form. `readAuthConfig` checks it, and so does `createAuth`.
   */
  readonly masterKey: string
  /** `PUBLIC_URL`: the origin of sign-in links and of the CSRF check. */
  readonly publicUrl: URL
  /**
   * The app's name: lowercase letters and digits with single hyphens. Issued
   * keys start with it and `_`, and it is the Bearer realm.
   */
  readonly app: string
  /** The app's name as its pages show it. Defaults to `app`. */
  readonly title?: string
  /**
   * The app's own scopes, beside `read` and `write`: each a list of rules, a
   * rule being methods and a path, exact or ending in `/*`. Keys with one are
   * Bearer-only. Checked here; a bad table throws.
   */
  readonly scopes?: AppScopes<S>
  /**
   * Path prefixes that need credentials besides `/api` and `/mcp`, such as
   * `/peer`. Every rule of an app scope lies inside one of them, so removing a
   * scope never makes a path public.
   */
  readonly protect?: readonly string[]
  /** The clock. Defaults to the system's. */
  readonly now?: () => Date
}

/** The auth module of one app. `S` is the app's own scopes. */
export interface Auth<S extends string = never> {
  readonly store: AuthStore
  /** Who the request is from, CSRF, and who may do what. */
  readonly middleware: MiddlewareHandler<AuthEnv<S>>
  /** Sign-in, sign-out and the Access page. */
  readonly routes: Hono<AuthEnv<S>>
  readonly publicUrl: URL
  readonly scopes: ScopeSet
}

/** The auth module over `db`. Throws for an app name, master key or scope table it cannot use. */
export async function createAuth<S extends string = never>(
  options: AuthOptions<S>,
): Promise<Auth<S>> {
  const masterKeyProblem = checkMasterKey(options.masterKey)
  if (masterKeyProblem !== null) {
    throw new RangeError(`${masterKeyProblem.variable}: ${masterKeyProblem.message}`)
  }
  const keyPrefix = keyPrefixOf(options.app)
  const scopes = scopeSet(options.scopes, options.protect)
  const now = options.now ?? (() => new Date())
  const title = options.title ?? options.app
  const keys = await deriveAuthKeys(options.masterKey)
  const store = createAuthStore({ db: options.db, keys, keyPrefix, scopes, now })
  const shared = { store, publicUrl: options.publicUrl, now, scopes }
  return {
    store,
    middleware: authMiddleware({
      ...shared,
      app: options.app,
      title,
    }) as unknown as MiddlewareHandler<AuthEnv<S>>,
    routes: authRoutes({ ...shared, title }) as unknown as Hono<AuthEnv<S>>,
    publicUrl: options.publicUrl,
    scopes,
  }
}

/**
 * Registers the auth module on `app`: the auth forms' body limit, the
 * middleware for every later route, and the module's own routes.
 */
export function useAuth<E extends Env, S extends string>(app: Hono<E>, auth: Auth<S>): void {
  const narrowed = app as unknown as Hono<AuthEnv<S>>
  narrowed.on("POST", ["/login", "/logout", "/access/*"], bodyLimitOf(AUTH_FORM_LIMIT))
  narrowed.use(auth.middleware)
  narrowed.route("/", auth.routes)
}

/** A key `issueKey` made: shown once, never stored. */
export interface IssuedKey {
  readonly id: string
  /** The key itself, `<app>_…`. Only its HMAC is stored. */
  readonly key: string
  /** The start of the key, which the Access page shows. */
  readonly prefix: string
  /**
   * `<PUBLIC_URL>/login#key=…`: the key is in the fragment, which never
   * reaches a server. Null for a key with an app scope, which is Bearer-only.
   */
  readonly link: string | null
}

export type IssueKeyResult =
  | ({ readonly ok: true } & IssuedKey)
  | { readonly ok: false; readonly problem: string }

/**
 * Issues a key from the app's own server code, as the Access page does. The
 * result is the only place the key exists: show it once. A route that calls
 * this must be behind `requireMaster()`.
 */
export async function issueKey<S extends string>(
  auth: Auth<S>,
  input: NewKey<S>,
): Promise<IssueKeyResult> {
  const created = await auth.store.createKey(input)
  if (!created.ok) return created
  const link = auth.scopes.opensSession(input.scope)
    ? `${auth.publicUrl.origin}/login#key=${created.key}`
    : null
  return { ...created, link }
}

/**
 * Revokes a key and ends every session it opened, from the app's own server
 * code. False when there was nothing to revoke. A route that calls this must
 * be behind `requireMaster()`.
 */
export function revokeKey<S extends string>(auth: Auth<S>, id: string): Promise<boolean> {
  return auth.store.revokeKey(id)
}

/**
 * Middleware for an app route that manages keys: it lets through only a
 * session opened with the master key. Put it on unsafe methods (`POST`,
 * `DELETE`) only: the CSRF check covers those, and the session cookie is
 * `SameSite=Lax`, so a `GET` route that changes keys could be reached from
 * another site's link. A Bearer key, whatever its scope, and a
 * session opened with an issued key get 403; no credentials get 401. It needs
 * `useAuth` before it: without the auth module's principal, it refuses.
 */
export function requireMaster(): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const principal = c.get("principal")
    if (principal === null) {
      return c.json(errorBody("unauthenticated", "Sign in with the master key."), 401)
    }
    if (principal === undefined || principal.keyId !== null || principal.sessionId === null) {
      return c.json(errorBody("forbidden", "This needs a session opened with the master key."), 403)
    }
    await next()
  }
}
