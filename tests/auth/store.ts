/**
 * The store over a real database: issued keys, sessions, expiry, revocation
 * and master-key rotation.
 */

import { sql } from "drizzle-orm"
import { describe, expect, test } from "vite-plus/test"

import { deriveAuthKeys, isMasterKey, looksLikeIssuedKey, mintKey } from "../../src/auth/crypto.ts"
import { scopeSet } from "../../src/auth/scopes.ts"
import { createAuthStore, SESSION_LIFETIME_MS, TOUCH_INTERVAL_MS } from "../../src/auth/store.ts"
import type { AppDatabase } from "../../src/sqlite/index.ts"

const MASTER = "master-key-for-tests-0123456789abcdef"
const ROTATED = "rotated-master-key-for-tests-0123456789"
const DAY = 24 * 60 * 60 * 1000
const KEY_PREFIX = "test_"

/** The store's tests, on the database `database()` gives for the current test. */
export function storeTests(database: () => Promise<AppDatabase>): void {
  async function setup(master = MASTER, start = Date.parse("2026-10-21T12:00:00Z")) {
    const db = await database()
    const clock = { now: start }
    const store = createAuthStore({
      db,
      keys: await deriveAuthKeys(master),
      keyPrefix: KEY_PREFIX,
      scopes: scopeSet(),
      now: () => new Date(clock.now),
    })
    return { store, clock, db }
  }

  async function issued(
    store: Awaited<ReturnType<typeof setup>>["store"],
    scope: "read" | "write",
  ) {
    const created = await store.createKey({ name: "phone", scope, expiresAt: null })
    if (!created.ok) throw new Error(created.problem)
    return created
  }

  describe("purpose keys", () => {
    test("refuse a master key shorter than 32 characters", async () => {
      await expect(deriveAuthKeys("x".repeat(31))).rejects.toThrow("at least 32")
    })

    test("are the same for the same master key and differ after rotation", async () => {
      const [a, b, c] = await Promise.all([
        deriveAuthKeys(MASTER),
        deriveAuthKeys(MASTER),
        deriveAuthKeys(ROTATED),
      ])
      expect(a.fingerprint).toBe(b.fingerprint)
      expect(a.fingerprint).not.toBe(c.fingerprint)
      expect(await isMasterKey(a, MASTER)).toBe(true)
      expect(await isMasterKey(c, MASTER)).toBe(false)
    })

    test("issued keys are the app prefix and 32 random bytes in base64url", () => {
      const { key, prefix } = mintKey(KEY_PREFIX)
      expect(key.startsWith(KEY_PREFIX)).toBe(true)
      expect(key.length).toBe(KEY_PREFIX.length + 43)
      expect(looksLikeIssuedKey(KEY_PREFIX, key)).toBe(true)
      expect(key.startsWith(prefix)).toBe(true)
      expect(mintKey(KEY_PREFIX).key).not.toBe(key)
    })
  })

  describe("issued keys", () => {
    test("are stored as an HMAC and a display prefix, never in the clear", async () => {
      const { store, db } = await setup()
      const created = await issued(store, "read")
      const [row] = await db.all<Record<string, unknown>>(sql`SELECT * FROM access_keys`)
      expect(row?.prefix).toBe(created.prefix)
      expect(row?.hash).not.toContain(created.key.slice(KEY_PREFIX.length))
      expect(JSON.stringify(row)).not.toContain(created.key)
    })

    test("authenticate as Bearer with their scope, and record when they were last used", async () => {
      const { store } = await setup()
      const created = await issued(store, "read")
      const principal = await store.authenticateBearer(created.key)
      expect(principal).toEqual({
        keyId: created.id,
        name: "phone",
        scope: "read",
        sessionId: null,
      })
      expect((await store.listKeys())[0]?.lastUsedAt).toBe("2026-10-21T12:00:00.000Z")
      const altered = `${created.key.slice(0, -1)}${created.key.endsWith("A") ? "B" : "A"}`
      expect(await store.authenticateBearer(altered)).toBeNull()
      expect(await store.authenticateBearer(MASTER)).toBeNull()
    })

    test("signing in records the last use at most once a minute, as Bearer use does", async () => {
      const { store, clock } = await setup()
      const created = await issued(store, "read")
      const start = new Date(clock.now).toISOString()
      expect(await store.authenticateBearer(created.key)).not.toBeNull()

      clock.now += TOUCH_INTERVAL_MS / 2
      expect(await store.openSession(created.key, "browser")).not.toBeNull()
      expect((await store.listKeys())[0]?.lastUsedAt).toBe(start)

      clock.now += TOUCH_INTERVAL_MS
      expect(await store.openSession(created.key, "browser")).not.toBeNull()
      expect((await store.listKeys())[0]?.lastUsedAt).toBe(new Date(clock.now).toISOString())
    })

    test("are refused by name, scope and expiry before anything is stored", async () => {
      const { store, clock } = await setup()
      expect(await store.createKey({ name: "  ", scope: "read", expiresAt: null })).toMatchObject({
        ok: false,
      })
      expect(
        await store.createKey({ name: "x", scope: "admin" as "read", expiresAt: null }),
      ).toMatchObject({ ok: false })
      expect(
        await store.createKey({ name: "x", scope: "read", expiresAt: new Date(clock.now) }),
      ).toMatchObject({ ok: false })
      expect(await store.listKeys()).toEqual([])
    })

    test("stop working when they expire", async () => {
      const { store, clock } = await setup()
      const created = await store.createKey({
        name: "laptop",
        scope: "write",
        expiresAt: new Date(clock.now + DAY),
      })
      if (!created.ok) throw new Error(created.problem)
      const session = await store.openSession(created.key, "test")
      expect(await store.authenticateBearer(created.key)).not.toBeNull()

      clock.now += DAY
      expect(await store.authenticateBearer(created.key)).toBeNull()
      expect(await store.findSession(session?.secret ?? "")).toBeNull()
      expect(await store.openSession(created.key, "test")).toBeNull()
      expect((await store.listKeys())[0]?.status).toBe("expired")
    })

    test("revoking one ends every session it opened, and nothing else", async () => {
      const { store } = await setup()
      const phone = await issued(store, "write")
      const first = await store.openSession(phone.key, "a")
      const second = await store.openSession(phone.key, "b")
      const master = await store.openSession(MASTER, "c")

      expect(await store.revokeKey(phone.id)).toBe(true)
      expect(await store.revokeKey(phone.id)).toBe(false)
      expect(await store.findSession(first?.secret ?? "")).toBeNull()
      expect(await store.findSession(second?.secret ?? "")).toBeNull()
      expect(await store.findSession(master?.secret ?? "")).not.toBeNull()
      expect(await store.authenticateBearer(phone.key)).toBeNull()
      expect(await store.openSession(phone.key, "d")).toBeNull()
      expect((await store.listKeys())[0]?.status).toBe("revoked")
      expect((await store.listSessions()).map((row) => row.name)).toEqual(["master"])
    })
  })

  describe("sessions", () => {
    test("store only the HMAC of their id", async () => {
      const { store, db } = await setup()
      const opened = await store.openSession(MASTER, "browser")
      const [row] = await db.all<Record<string, unknown>>(sql`SELECT * FROM sessions`)
      expect(opened?.principal).toMatchObject({ keyId: null, name: "master", scope: null })
      expect(JSON.stringify(row)).not.toContain(opened?.secret)
      expect(row?.user_agent).toBe("browser")
    })

    test("carry the scope of the key that opened them", async () => {
      const { store } = await setup()
      const reader = await issued(store, "read")
      const opened = await store.openSession(reader.key, "browser")
      const found = await store.findSession(opened?.secret ?? "")
      expect(found?.principal).toMatchObject({ keyId: reader.id, scope: "read" })
      expect(await store.openSession("test_not-a-key", "browser")).toBeNull()
    })

    test("last 90 days after their last use, extended at most once a minute", async () => {
      const { store, clock } = await setup()
      const opened = await store.openSession(MASTER, "browser")
      const secret = opened?.secret ?? ""

      clock.now += TOUCH_INTERVAL_MS / 2
      expect((await store.findSession(secret))?.extendedTo).toBeNull()

      clock.now += TOUCH_INTERVAL_MS
      const extended = await store.findSession(secret)
      expect(extended?.extendedTo?.getTime()).toBe(clock.now + SESSION_LIFETIME_MS)

      clock.now += SESSION_LIFETIME_MS - 1
      expect(await store.findSession(secret)).not.toBeNull()
      clock.now += SESSION_LIFETIME_MS
      expect(await store.findSession(secret)).toBeNull()
    })

    test("signing out and ending a session from the Access page both delete it", async () => {
      const { store } = await setup()
      const a = await store.openSession(MASTER, "a")
      const b = await store.openSession(MASTER, "b")
      await store.closeSession(a?.secret ?? "")
      expect(await store.findSession(a?.secret ?? "")).toBeNull()
      expect(await store.endSession(b?.principal.sessionId ?? "")).toBe(true)
      expect(await store.findSession(b?.secret ?? "")).toBeNull()
      expect(await store.endSession(b?.principal.sessionId ?? "")).toBe(false)
    })
  })

  describe("master-key rotation", () => {
    test("leaves earlier keys and sessions inactive until they are deleted", async () => {
      const before = await setup(MASTER)
      const phone = await issued(before.store, "write")
      const session = await before.store.openSession(phone.key, "phone")
      const masterSession = await before.store.openSession(MASTER, "laptop")

      const after = await setup(ROTATED)
      expect(await after.store.authenticateBearer(phone.key)).toBeNull()
      expect(await after.store.findSession(session?.secret ?? "")).toBeNull()
      expect(await after.store.findSession(masterSession?.secret ?? "")).toBeNull()
      expect(await after.store.openSession(MASTER, "laptop")).toBeNull()
      expect((await after.store.listKeys()).map((row) => row.status)).toEqual(["inactive"])
      expect(await after.store.listSessions()).toEqual([])

      const fresh = await issued(after.store, "read")
      expect(await after.store.countInactive()).toEqual({ keys: 1, sessions: 2 })
      expect(await after.store.deleteInactive()).toEqual({ keys: 1, sessions: 2 })
      expect(await after.store.countInactive()).toEqual({ keys: 0, sessions: 0 })
      expect((await after.store.listKeys()).map((row) => row.id)).toEqual([fresh.id])
    })

    test("back to the earlier master key brings its rows back", async () => {
      const before = await setup(MASTER)
      const phone = await issued(before.store, "write")
      const session = await before.store.openSession(phone.key, "phone")
      const after = await setup(ROTATED)
      // Not this master key's to revoke or end: nothing changes.
      expect(await after.store.revokeKey(phone.id)).toBe(false)
      expect(await after.store.endSession(session?.principal.sessionId ?? "")).toBe(false)
      const restored = await setup(MASTER)
      expect(await restored.store.authenticateBearer(phone.key)).not.toBeNull()
      expect(await restored.store.findSession(session?.secret ?? "")).not.toBeNull()
    })
  })
}
