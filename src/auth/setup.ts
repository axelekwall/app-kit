/**
 * Setting the auth module up in an app: the purpose keys, the store, and the
 * middleware and routes, registered on the app in the order they need.
 *
 * `useAuth` goes after the Host check and the app's own body limits, and
 * before the app's routes (`/server`, "Order matters"): a route registered
 * before it is not behind it.
 */

import type { Env, Hono, MiddlewareHandler } from "hono"

import { bodyLimitOf } from "../server/middleware.ts"
import type { AppDatabase } from "../sqlite/database.ts"
import { AUTH_FORM_LIMIT } from "./config.ts"
import { deriveAuthKeys, keyPrefixOf } from "./crypto.ts"
import { authMiddleware, type AuthEnv } from "./middleware.ts"
import { authRoutes } from "./routes.tsx"
import { type AuthStore, createAuthStore } from "./store.ts"

export interface AuthOptions {
  /** The database holding the auth tables (`migrations/auth/`). */
  readonly db: AppDatabase
  /** `MASTER_KEY`, at least 32 characters; `readAuthConfig` checks it. */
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
  /** The clock. Defaults to the system's. */
  readonly now?: () => Date
}

export interface Auth {
  readonly store: AuthStore
  /** Who the request is from, CSRF, and who may do what. */
  readonly middleware: MiddlewareHandler<AuthEnv>
  /** Sign-in, sign-out and the Access page. */
  readonly routes: Hono<AuthEnv>
}

/** The auth module over `db`. Throws for an app name or master key it cannot use. */
export async function createAuth(options: AuthOptions): Promise<Auth> {
  const keyPrefix = keyPrefixOf(options.app)
  const now = options.now ?? (() => new Date())
  const title = options.title ?? options.app
  const keys = await deriveAuthKeys(options.masterKey)
  const store = createAuthStore({ db: options.db, keys, keyPrefix, now })
  const shared = { store, publicUrl: options.publicUrl, now }
  return {
    store,
    middleware: authMiddleware({ ...shared, app: options.app, title }),
    routes: authRoutes({ ...shared, title }),
  }
}

/**
 * Registers the auth module on `app`: the auth forms' body limit, the
 * middleware for every later route, and the module's own routes.
 */
export function useAuth<E extends Env>(app: Hono<E>, auth: Auth): void {
  const narrowed = app as unknown as Hono<AuthEnv>
  narrowed.on("POST", ["/login", "/logout", "/access/*"], bodyLimitOf(AUTH_FORM_LIMIT))
  narrowed.use(auth.middleware)
  narrowed.route("/", auth.routes)
}
