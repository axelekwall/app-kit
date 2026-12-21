/**
 * Scopes: rules over methods and routes, checked in one place (app standard,
 * "Issued keys").
 *
 * - `read` allows safe methods only, and `POST /mcp`, where the MCP server
 *   lists and runs only the read tools for it.
 * - `write` allows everything except key management.
 * - Key management (`/access`) needs a session opened with the master key,
 *   whatever the scope; `authorize` checks that before any scope is asked.
 * - An app's own scopes are a table of rules, passed to `createAuth` as data.
 *   A rule is a set of methods and a path, exact or with a trailing `/*`; no
 *   regular expressions. A key with an app scope is Bearer-only: it cannot
 *   open a session.
 * - The paths that need credentials are `/api`, `/mcp` and the prefixes the
 *   app lists in `protect`. Every rule of an app scope lies inside them, so
 *   removing a scope disables its keys and never makes a path public.
 */

export const BUILT_IN_SCOPES = ["read", "write"] as const
export type BuiltInScope = (typeof BUILT_IN_SCOPES)[number]

/** The methods a rule can name. A rule that names `GET` also allows `HEAD`, as Hono routes it. */
export const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const
export type Method = (typeof METHODS)[number]

export interface AppScopeRule {
  readonly methods: readonly Method[]
  /**
   * `/peer/v1/status` allows that path only; `/peer/v1/*` allows `/peer/v1`
   * and everything under it. Compared with the decoded path the router
   * matches.
   */
  readonly path: string
}

/** An app's own scopes by name, each a list of rules. */
export type AppScopes<S extends string> = Readonly<Record<S, readonly AppScopeRule[]>>

/** The scopes of one app, built-in and its own, as the rest of the module asks about them. */
export interface ScopeSet {
  /** Every scope, built-in ones first. */
  readonly names: readonly string[]
  readonly has: (name: string) => boolean
  /** Whether a key with this scope can sign in a browser: the built-in scopes only. */
  readonly opensSession: (name: string) => boolean
  /** Whether a key with this scope may send `method` to `path`. */
  readonly allows: (name: string, method: string, path: string) => boolean
  /** Whether `path` needs credentials: `/api`, `/mcp` or a prefix the app protects. */
  readonly protects: (path: string) => boolean
  /** The rules of an app scope as text, such as `GET /peer/v1/*`; empty for a built-in one. */
  readonly describe: (name: string) => string
}

/** The paths of the auth module itself, which no app scope may name. */
const RESERVED = ["/login", "/logout", "/access"]
/** The prefixes that always need credentials. */
const PROTECTED = ["/api", "/mcp"]
const RESERVED_NAMES = new Set<string>([...BUILT_IN_SCOPES, "master"])
const NAME = /^[a-z][a-z0-9-]{0,63}$/
/** Plain segments, optionally ending in `/*`; `.` and `..` are refused separately. */
const PATH = /^(?:\/[A-Za-z0-9._~!$&'()+,;=:@-]+)*(?:\/\*)?$/
const SAFE_METHODS = new Set(["GET", "HEAD"])

const BUILT_IN_RULES: Readonly<Record<BuiltInScope, (method: string, path: string) => boolean>> = {
  // MCP sends every call, reads included, as a POST to `/mcp`; there the scope
  // decides which tools are listed and callable instead.
  read: (method, path) => SAFE_METHODS.has(method) || (method === "POST" && path === "/mcp"),
  write: () => true,
}

export function isBuiltInScope(value: string): value is BuiltInScope {
  return (BUILT_IN_SCOPES as readonly string[]).includes(value)
}

/** Whether `path` is `prefix` or below it. */
export function under(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

interface CheckedRule {
  readonly methods: ReadonlySet<string>
  /** The path without its `/*`. */
  readonly base: string
  readonly prefix: boolean
}

function ruleCovers(rule: CheckedRule, path: string): boolean {
  return rule.prefix ? under(path, rule.base) : path === rule.base
}

function ruleAllows(rule: CheckedRule, method: string, path: string): boolean {
  const methodAllowed = rule.methods.has(method) || (method === "HEAD" && rule.methods.has("GET"))
  return methodAllowed && ruleCovers(rule, path)
}

function plainPath(path: string): boolean {
  return (
    path !== "" &&
    PATH.test(path) &&
    !path.endsWith("/*") &&
    !path.split("/").some((segment) => segment === "." || segment === "..")
  )
}

/**
 * Every problem with an app's scope table and the prefixes it protects, each
 * naming the scope and the rule.
 */
export function scopeTableProblems(
  scopes: AppScopes<string>,
  protect: readonly string[] = [],
): string[] {
  const problems: string[] = []
  for (const path of protect) {
    if (!plainPath(path)) {
      problems.push(
        `protect ${JSON.stringify(path)}: a prefix is a path of plain segments, such as /peer.`,
      )
    } else if (RESERVED.some((reserved) => under(path, reserved) || under(reserved, path))) {
      problems.push(`protect ${path}: it reaches the auth module's own paths.`)
    }
  }
  const prefixes = [...PROTECTED, ...protect]
  for (const [name, rules] of Object.entries(scopes)) {
    if (!NAME.test(name)) {
      problems.push(
        `${JSON.stringify(name)}: a scope's name is a lowercase letter, then letters, digits or hyphens, at most 64 characters.`,
      )
    } else if (RESERVED_NAMES.has(name)) {
      problems.push(`${JSON.stringify(name)}: the name is the auth module's own.`)
    }
    // The table is data, possibly from outside TypeScript: its shape is checked
    // before it is read, so a wrong one is a problem rather than a TypeError.
    if (!Array.isArray(rules)) {
      problems.push(`${name}: a scope is a list of rules, each { methods, path }.`)
      continue
    }
    if (rules.length === 0) {
      problems.push(`${name}: a scope needs at least one rule.`)
      continue
    }
    for (const [index, rule] of (rules as readonly unknown[]).entries()) {
      const { methods, path } = (rule ?? {}) as { methods?: unknown; path?: unknown }
      // Values are shown only once they are known to be text: anything else may not convert.
      const label =
        Array.isArray(methods) &&
        methods.every((method) => typeof method === "string") &&
        typeof path === "string"
          ? `${name}: ${methods.join(",")} ${path}`
          : `${name}: rule ${index + 1}`
      if (
        !Array.isArray(methods) ||
        methods.length === 0 ||
        methods.some((method) => !(METHODS as readonly unknown[]).includes(method))
      ) {
        problems.push(`${label}: the methods are one or more of ${METHODS.join(", ")}.`)
      }
      if (
        typeof path !== "string" ||
        path === "" ||
        !PATH.test(path) ||
        path.split("/").some((segment) => segment === "." || segment === "..")
      ) {
        problems.push(
          `${label}: the path starts with /, is exact or ends in /*, with no other * and no . or .. segments.`,
        )
        continue
      }
      const prefix = path.endsWith("/*")
      const base = prefix ? path.slice(0, -2) : path
      const reserved = RESERVED.find(
        (path) => under(base, path) || (prefix && (base === "" || under(path, base))),
      )
      if (reserved !== undefined) {
        problems.push(`${label}: no app scope may name ${reserved}, which is the auth module's.`)
      } else if (!prefixes.some((prefix) => under(base, prefix))) {
        problems.push(
          `${label}: the path is outside /api, /mcp and the protected prefixes; add its prefix to protect.`,
        )
      }
    }
  }
  return problems
}

/** The scope set of an app. Throws for a table `scopeTableProblems` finds fault with. */
export function scopeSet(
  scopes: AppScopes<string> = {},
  protect: readonly string[] = [],
): ScopeSet {
  const problems = scopeTableProblems(scopes, protect)
  if (problems.length > 0) {
    throw new RangeError(`The app's scopes are not valid:\n  ${problems.join("\n  ")}`)
  }
  const own = new Map<string, readonly CheckedRule[]>()
  const texts = new Map<string, string>()
  for (const [name, rules] of Object.entries(scopes)) {
    own.set(
      name,
      rules.map((rule) => {
        const prefix = rule.path.endsWith("/*")
        const base = prefix ? rule.path.slice(0, -2) : rule.path
        return { methods: new Set<string>(rule.methods), base, prefix }
      }),
    )
    texts.set(name, rules.map((rule) => `${rule.methods.join(", ")} ${rule.path}`).join("; "))
  }
  const prefixes = [...PROTECTED, ...protect]
  return {
    names: [...BUILT_IN_SCOPES, ...own.keys()],
    has: (name) => isBuiltInScope(name) || own.has(name),
    opensSession: (name) => isBuiltInScope(name),
    allows: (name, method, path) =>
      isBuiltInScope(name)
        ? BUILT_IN_RULES[name](method, path)
        : (own.get(name)?.some((rule) => ruleAllows(rule, method, path)) ?? false),
    protects: (path) => prefixes.some((prefix) => under(path, prefix)),
    describe: (name) => texts.get(name) ?? "",
  }
}
