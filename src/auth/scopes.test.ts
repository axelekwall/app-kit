import { describe, expect, test } from "vite-plus/test"

import { type AppScopes, scopeSet, scopeTableProblems } from "./scopes.ts"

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
    expect(scopeTableProblems({ peer: [{ methods: ["GET"], path: "/accessories/*" }] })).toEqual([])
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
    expect(scopes.covers("/peer/v1/a")).toBe(true)
    expect(scopes.covers("/peer/v10")).toBe(false)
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
