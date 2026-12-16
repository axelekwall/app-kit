/**
 * Scopes: rules over methods and routes, checked in one place (app template,
 * "Issued keys").
 *
 * - `read` allows safe methods only, and `POST /mcp`, where the MCP server
 *   lists and runs only the read tools for it.
 * - `write` allows everything except key management.
 * - Key management (`/access`) needs a session opened with the master key,
 *   whatever the scope; `authorize` in the middleware checks that before any
 *   scope is asked.
 *
 * The standard lets an app add scopes of its own that allow only a named route
 * prefix. Those are Bearer-only and cannot open a session.
 */

export const BUILT_IN_SCOPES = ["read", "write"] as const
export type BuiltInScope = (typeof BUILT_IN_SCOPES)[number]

export interface ScopeRule {
  /** Whether a request with this method to this path is allowed. */
  allows(method: string, path: string): boolean
  /** Whether a key with this scope can sign in a browser. App scopes cannot. */
  readonly opensSession: boolean
}

const SAFE_METHODS = new Set(["GET", "HEAD"])

export const SCOPE_RULES: Readonly<Record<BuiltInScope, ScopeRule>> = {
  // MCP sends every call, reads included, as a POST to `/mcp`; there the scope
  // decides which tools are listed and callable instead.
  read: {
    allows: (method, path) => SAFE_METHODS.has(method) || (method === "POST" && path === "/mcp"),
    opensSession: true,
  },
  write: { allows: () => true, opensSession: true },
}

export function isBuiltInScope(value: string): value is BuiltInScope {
  return (BUILT_IN_SCOPES as readonly string[]).includes(value)
}
