import { describe, expect, test } from "vite-plus/test"

import { readAuthConfig } from "./config.ts"

const MASTER = "master-key-for-the-config-test-0123456789"

function problems(result: ReturnType<typeof readAuthConfig>) {
  return result.ok
    ? []
    : result.problems.map((problem) => `${problem.variable}: ${problem.message}`)
}

describe("a deployed app", () => {
  test("runs with keys and its master key", () => {
    expect(readAuthConfig({ MASTER_KEY: MASTER }, { dev: false })).toEqual({
      ok: true,
      config: { mode: "keys", masterKey: MASTER },
    })
  })

  test("refuses AUTH=none outside the dev server", () => {
    const result = readAuthConfig({ AUTH: "none" }, { dev: false })
    expect(problems(result)).toEqual([
      `AUTH: "none" is accepted only under the local dev server (vp run dev). Set MASTER_KEY and AUTH=keys.`,
    ])
  })

  test("requires a master key of at least 32 characters, without repeating it", () => {
    expect(problems(readAuthConfig({}, { dev: false }))[0]).toContain("MASTER_KEY: required")
    const short = problems(readAuthConfig({ MASTER_KEY: "short" }, { dev: false }))
    expect(short).toEqual(["MASTER_KEY: expected at least 32 characters, got 5."])
  })

  test("refuses a master key with a line break, which the sign-in page cannot submit", () => {
    const result = readAuthConfig({ MASTER_KEY: `${MASTER}\n` }, { dev: false })
    expect(problems(result)).toEqual(["MASTER_KEY: expected one line, got a line break in it."])
  })

  test("refuses a master key too long for the sign-in form", () => {
    const result = readAuthConfig({ MASTER_KEY: "k".repeat(5000) }, { dev: false })
    expect(problems(result)[0]).toContain("sign-in form body fits 4096 bytes")
  })

  test("names each bad setting at once", () => {
    expect(problems(readAuthConfig({ AUTH: "maybe", MASTER_KEY: "x" }, { dev: false }))).toEqual([
      'AUTH: expected "keys" or "none", got "maybe".',
      "MASTER_KEY: expected at least 32 characters, got 1.",
    ])
  })
})

describe("under the dev server", () => {
  test("runs with keys when a master key is set", () => {
    expect(readAuthConfig({ MASTER_KEY: MASTER }, { dev: true })).toMatchObject({
      ok: true,
      config: { mode: "keys" },
    })
  })

  test("runs without auth otherwise", () => {
    expect(readAuthConfig({}, { dev: true })).toEqual({ ok: true, config: { mode: "none" } })
    expect(readAuthConfig({ AUTH: "none", MASTER_KEY: MASTER }, { dev: true })).toEqual({
      ok: true,
      config: { mode: "none" },
    })
  })
})
