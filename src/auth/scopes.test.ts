import { describe, expect, test } from "vite-plus/test"

import {
  type AppScopes,
  scopeSet as withPrefixes,
  scopeTableProblems as problemsOf,
} from "./scopes.ts"

/** The table with `/peer`, `/hooks` and `/x` protected, as most tests here need. */
const PROTECT = ["/peer", "/hooks", "/x", "/a-b"]
const scopeTableProblems = (scopes: AppScopes<string>) => problemsOf(scopes, PROTECT)
const scopeSet = (scopes: AppScopes<string>) => withPrefixes(scopes, PROTECT)

describe("a scope table", () => {
  test("refuses reserved and malformed names", () => {
    for (const name of ["read", "write", "master", "Peer", "1peer", "pe er", "x".repeat(65)]) {
      expect(scopeTableProblems({ [name]: [{ methods: ["GET"], path: "/x" }] }), name).toHaveLength(
        1,
      )
    }
  })

  test("refuses a scope without rules, or a rule without methods or with an unknown one", () => {
    expect(scopeTableProblems({ peer: [] })).toHaveLength(1)
    expect(scopeTableProblems({ peer: [{ methods: [], path: "/x" }] })).toHaveLength(1)
    const unknown = { peer: [{ methods: ["CONNECT"], path: "/x" }] } as unknown as AppScopes<string>
    expect(scopeTableProblems(unknown)).toHaveLength(1)
  })

  test("refuses rules of the wrong shape as problems, without throwing", () => {
    const tables = [
      { peer: [{ methods: "GET", path: "/x" }] },
      { peer: [{ methods: ["GET"], path: 1 }] },
      { peer: [{ methods: ["GET"] }] },
      { peer: "GET /x" },
      // Parsed JSON can hold values that cannot even be turned into text.
      JSON.parse('{ "peer": [{ "methods": ["GET"], "path": { "toString": null } }] }'),
      JSON.parse('{ "peer": [{ "methods": [{ "toString": null }], "path": "/x" }] }'),
    ] as unknown as AppScopes<string>[]
    for (const table of tables) {
      expect(scopeTableProblems(table), JSON.stringify(table)).toHaveLength(1)
      expect(() => scopeSet(table)).toThrow("not valid")
    }
  })

  test("takes a path exact or ending in /*, and nothing else", () => {
    for (const path of ["/peer", "/peer/v1/status", "/peer/v1/*", "/a-b/c.d/*"]) {
      expect(scopeTableProblems({ peer: [{ methods: ["GET"], path }] }), path).toEqual([])
    }
    for (const path of [
      "",
      "/",
      "peer",
      "/peer*",
      "/peer/*/x",
      "/pe*er",
      "/peer//x",
      "/peer/../access",
      "/peer/./x",
      "/peer/%61",
      "/peer?x",
      "/peer/",
    ]) {
      expect(scopeTableProblems({ peer: [{ methods: ["GET"], path }] }), path).toHaveLength(1)
    }
  })

  test("refuses a rule that reaches the auth module's own paths", () => {
    for (const path of ["/*", "/login", "/logout/x", "/access", "/access/*", "/access/keys"]) {
      const problems = scopeTableProblems({ peer: [{ methods: ["GET"], path }] })
      expect(problems, path).toHaveLength(1)
      expect(problems[0]).toContain("no app scope may name")
    }
    expect(
      problemsOf({ peer: [{ methods: ["GET"], path: "/accessories/*" }] }, ["/accessories"]),
    ).toEqual([])
  })

  test("refuses a rule outside /api, /mcp and the protected prefixes, and bad prefixes", () => {
    expect(problemsOf({ peer: [{ methods: ["GET"], path: "/api/peer/*" }] })).toEqual([])
    expect(problemsOf({ peer: [{ methods: ["GET"], path: "/peer/v1/*" }] })[0]).toContain(
      "add its prefix to protect",
    )
    for (const prefix of ["/", "/*", "/acc/../access", "/access", "peer"]) {
      expect(problemsOf({}, [prefix]), prefix).toHaveLength(1)
    }
  })

  test("protects /api, /mcp and its prefixes, whatever the scopes", () => {
    const set = withPrefixes({}, ["/peer"])
    expect(["/api", "/mcp/x", "/peer/v2"].every(set.protects)).toBe(true)
    expect(set.protects("/peers")).toBe(false)
  })

  test("names every problem when the set is built", () => {
    expect(() => scopeSet({ read: [], peer: [{ methods: ["GET"], path: "/login" }] })).toThrow(
      /read.*\n.*read: a scope needs at least one rule.*\n.*no app scope may name \/login/s,
    )
  })
})

describe("a scope set", () => {
  const scopes = scopeSet({
    peer: [{ methods: ["GET"], path: "/peer/v1/*" }],
    hook: [{ methods: ["POST", "PUT"], path: "/hooks/release" }],
  })

  test("lists the built-in scopes first, and only they open sessions", () => {
    expect(scopes.names).toEqual(["read", "write", "peer", "hook"])
    expect(scopes.names.filter(scopes.opensSession)).toEqual(["read", "write"])
    expect(scopes.has("peer")).toBe(true)
    expect(scopes.has("admin")).toBe(false)
  })

  test("a prefix rule allows its base and below, not a longer name", () => {
    expect(scopes.allows("peer", "GET", "/peer/v1")).toBe(true)
    expect(scopes.allows("peer", "GET", "/peer/v1/a/b")).toBe(true)
    expect(scopes.allows("peer", "GET", "/peer/v10")).toBe(false)
  })

  test("an exact rule allows its path and listed methods only; GET admits HEAD", () => {
    expect(scopes.allows("hook", "PUT", "/hooks/release")).toBe(true)
    expect(scopes.allows("hook", "POST", "/hooks/release/x")).toBe(false)
    expect(scopes.allows("hook", "DELETE", "/hooks/release")).toBe(false)
    expect(scopes.allows("peer", "HEAD", "/peer/v1/x")).toBe(true)
    expect(scopes.allows("hook", "HEAD", "/hooks/release")).toBe(false)
  })

  test("the built-in scopes keep their rules", () => {
    expect(scopes.allows("read", "GET", "/hooks/release")).toBe(true)
    expect(scopes.allows("read", "POST", "/hooks/release")).toBe(false)
    expect(scopes.allows("read", "POST", "/mcp")).toBe(true)
    expect(scopes.allows("write", "DELETE", "/anything")).toBe(true)
    expect(scopes.allows("admin", "GET", "/peer/v1")).toBe(false)
  })

  test("describes an app scope's rules", () => {
    expect(scopes.describe("hook")).toBe("POST, PUT /hooks/release")
    expect(scopes.describe("read")).toBe("")
  })
})
