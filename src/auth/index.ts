/**
 * The auth module (app standard, "Auth"): one owner, a master key, named issued
 * keys with scopes, sessions, and the sign-in and Access pages. Web Crypto,
 * Hono and `/sqlite`'s `AppDatabase` only, so it runs on Workers and on Node.
 * Its tables ship as SQL in `migrations/auth/`, which an app copies into its
 * own migrations.
 */

export { authorize, routeClass, type Decision, type RouteClass } from "./authorize.ts"
export {
  AUTH_FORM_LIMIT,
  readAuthConfig,
  SESSION_COOKIE,
  type AuthConfig,
  type AuthConfigResult,
  type AuthMode,
  type AuthSettings,
  type ConfigProblem,
} from "./config.ts"
export { isAppName, MASTER_KEY_MIN_LENGTH } from "./crypto.ts"
export { type AuthEnv, type AuthVariables } from "./middleware.ts"
export {
  BUILT_IN_SCOPES,
  isBuiltInScope,
  METHODS,
  scopeTableProblems,
  type AppScopeRule,
  type AppScopes,
  type BuiltInScope,
  type Method,
  type ScopeSet,
} from "./scopes.ts"
export {
  createAuth,
  issueKey,
  requireMaster,
  revokeKey,
  useAuth,
  type Auth,
  type AuthOptions,
  type IssuedKey,
  type IssueKeyResult,
} from "./setup.ts"
export {
  KEY_NAME_MAX_LENGTH,
  SESSION_LIFETIME_MS,
  TOUCH_INTERVAL_MS,
  type AuthStore,
  type CreateKeyResult,
  type KeyRow,
  type KeyStatus,
  type NewKey,
  type OpenedSession,
  type Principal,
  type SessionRow,
} from "./store.ts"
