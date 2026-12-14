/**
 * Who may do what, in one place (app standard, "Issued keys").
 *
 * Every request the auth module sees is classified by its path:
 *
 * | Paths | Who |
 * |---|---|
 * | `/login` | anyone: the sign-in page and its form |
 * | `/logout` | any session |
 * | `/access` | a session opened with the master key (key management) |
 * | `/api/*`, `/mcp/*`, and the paths the app's scopes name | the master key's session, or a key whose scope allows the method and path |
 * | anything else | anyone: the SPA's files and shell, which hold no data |
 *
 * `/healthz` is answered before the auth module (`/server`, "Order matters").
 */

import { type ScopeSet, under } from "./scopes.ts"
import type { Principal } from "./store.ts"

export type RouteClass = "public" | "session" | "master" | "scoped"

export type Decision = "allow" | "unauthenticated" | "forbidden"

export function routeClass(path: string, scopes: ScopeSet): RouteClass {
  if (under(path, "/login")) return "public"
  if (under(path, "/logout")) return "session"
  if (under(path, "/access")) return "master"
  if (under(path, "/api") || under(path, "/mcp") || scopes.covers(path)) return "scoped"
  return "public"
}

export function authorize(
  principal: Principal | null,
  method: string,
  path: string,
  scopes: ScopeSet,
): Decision {
  const route = routeClass(path, scopes)
  if (route === "public") return "allow"
  if (principal === null) return "unauthenticated"
  switch (route) {
    case "session":
      return principal.sessionId === null ? "forbidden" : "allow"
    case "master":
      return principal.keyId === null && principal.sessionId !== null ? "allow" : "forbidden"
    case "scoped": {
      if (principal.scope === null) return "allow"
      return scopes.allows(principal.scope, method, path) ? "allow" : "forbidden"
    }
  }
}
