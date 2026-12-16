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
 * | `/api/*`, `/mcp/*` | the master key's session, or a key whose scope allows the method and path |
 * | anything else | anyone: the SPA's files and shell, which hold no data |
 *
 * `/healthz` is answered before the auth module (`/server`, "Order matters").
 */

import { SCOPE_RULES } from "./scopes.ts"
import type { Principal } from "./store.ts"

export type RouteClass = "public" | "session" | "master" | "scoped"

export type Decision = "allow" | "unauthenticated" | "forbidden"

function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

export function routeClass(path: string): RouteClass {
  if (under(path, "/login")) return "public"
  if (under(path, "/logout")) return "session"
  if (under(path, "/access")) return "master"
  if (under(path, "/api") || under(path, "/mcp")) return "scoped"
  return "public"
}

export function authorize(principal: Principal | null, method: string, path: string): Decision {
  const route = routeClass(path)
  if (route === "public") return "allow"
  if (principal === null) return "unauthenticated"
  switch (route) {
    case "session":
      return principal.sessionId === null ? "forbidden" : "allow"
    case "master":
      return principal.keyId === null && principal.sessionId !== null ? "allow" : "forbidden"
    case "scoped": {
      if (principal.scope === null) return "allow"
      return SCOPE_RULES[principal.scope].allows(method, path) ? "allow" : "forbidden"
    }
  }
}
