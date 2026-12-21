/**
 * What the auth module adds to the first app's: app scopes as a table of rules,
 * `issueKey` and `revokeKey` behind `requireMaster()`, the principal in the
 * app's handlers, and last-used writes skipped within the interval.
 */

import { sql } from "drizzle-orm"
import { Hono } from "hono"
import { describe, expect, test } from "vite-plus/test"

import {
  AUTH_FORM_LIMIT,
  type AuthEnv,
  createAuth,
  issueKey,
  TOUCH_INTERVAL_MS,
  useAuth,
} from "../../src/auth/index.ts"
import type { AppDatabase } from "../../src/sqlite/index.ts"
import { errorCode, sessionCookieOf } from "../../src/testing/auth.ts"
import {
  APP,
  authTestApp,
  MASTER,
  PUBLIC,
  PROTECT,
  request,
  SCOPES,
  type TestScope,
} from "./app.ts"

/** The additions' tests, on the database `database()` gives for the current test. */
export function additionsTests(database: () => Promise<AppDatabase>): void {
  async function setup() {
    const test = await authTestApp(await database(), { scopes: true })
    const appKey = async (scope: TestScope, name = `${scope}-key`) => {
      const created = await test.store.createKey({ name, scope, expiresAt: null })
      if (!created.ok) throw new Error(created.problem)
      return created
    }
    return { ...test, appKey }
  }

  function form(path: string, cookie: string | undefined, fields: Record<string, string>) {
    return request(path, {
      method: "POST",
      ...(cookie === undefined ? {} : { cookie }),
      body: new URLSearchParams(fields),
    })
  }

  describe("app scopes", () => {
    test("allow a key only the methods and paths of its rules", async () => {
      const { app, appKey } = await setup()
      const { key: peer } = await appKey("peer")
      const send = (path: string, method = "GET") =>
        app.fetch(request(path, { method, bearer: peer }))

      expect((await send("/peer/v1/status")).status).toBe(200)
      expect((await send("/peer/v1")).status).toBe(200)
      // A rule that names GET allows HEAD too.
      expect((await send("/peer/v1/status", "HEAD")).status).toBe(200)

      for (const [path, method] of [
        ["/peer/v1/status", "POST"],
        ["/peer/v1/status", "DELETE"],
        ["/api/status", "GET"],
        ["/hooks/release", "POST"],
        ["/access", "GET"],
      ] as const) {
        const refused = await send(path, method)
        expect(refused.status, `${method} ${path}`).toBe(403)
      }
      expect(await errorCode(await send("/api/status"))).toBe("forbidden")
    })

    test("an exact rule allows that path only", async () => {
      const { app, appKey } = await setup()
      const { key: hook } = await appKey("hook")
      const send = (path: string, method: string) =>
        app.fetch(request(path, { method, bearer: hook }))
      expect((await send("/hooks/release", "POST")).status).toBe(200)
      expect((await send("/hooks/release", "GET")).status).toBe(403)
      expect((await send("/hooks/release/x", "POST")).status).toBe(403)
      expect((await send("/api/releases/latest", "GET")).status).toBe(200)
      expect((await send("/api/status", "GET")).status).toBe(403)
    })

    test("make the paths they name need credentials, and answer them in JSON", async () => {
      const { app, key } = await setup()
      const anonymous = await app.fetch(request("/peer/v1/status"))
      expect(anonymous.status).toBe(401)
      expect(await errorCode(anonymous)).toBe("unauthenticated")
      expect(anonymous.headers.get("www-authenticate")).toBe(`Bearer realm="${APP}"`)
      // The built-in scopes reach them by their own rules.
      const { key: reader } = await key("read")
      expect((await app.fetch(request("/peer/v1/status", { bearer: reader }))).status).toBe(200)
      expect(
        (await app.fetch(request("/hooks/release", { method: "POST", bearer: reader }))).status,
      ).toBe(403)
    })

    test("cannot open a session, by the sign-in page or the store", async () => {
      const { app, store, appKey } = await setup()
      const { key: peer } = await appKey("peer")
      const signIn = await app.fetch(form("/login", undefined, { key: peer }))
      expect(signIn.status).toBe(401)
      expect(sessionCookieOf(signIn)).toBeNull()
      expect(await store.openSession(peer, "browser")).toBeNull()
      expect(await store.listSessions()).toEqual([])
    })

    test("are offered on the Access page, which creates a key with one", async () => {
      const { app } = await setup()
      const signIn = await app.fetch(form("/login", undefined, { key: MASTER }))
      const cookie = sessionCookieOf(signIn) ?? ""
      const page = await (await app.fetch(request("/access", { cookie }))).text()
      expect(page).toContain('<option value="peer">peer: GET /peer/v1/*, Bearer only</option>')
      expect(page).toContain("hook: POST /hooks/release; GET /api/releases/*, Bearer only")

      const created = await app.fetch(
        form("/access/keys", cookie, { name: "other-instance", scope: "peer", expires: "never" }),
      )
      expect(created.status).toBe(201)
      const html = await created.text()
      const key = /value="(test_[A-Za-z0-9_-]{43})"/.exec(html)?.[1] ?? ""
      expect((await app.fetch(request("/peer/v1/status", { bearer: key }))).status).toBe(200)
      // Bearer only: no sign-in link and no QR code for it.
      expect(html).not.toContain("#key=")
      expect(html).not.toContain("<svg")
      expect(html).toContain("Its scope is Bearer only")
    })

    test("removed from the table, disable their keys and leave their paths protected", async () => {
      const db = await database()
      const before = await authTestApp(db, { scopes: true })
      const peer = await before.store.createKey({ name: "peer", scope: "peer", expiresAt: null })
      if (!peer.ok) throw new Error(peer.problem)
      const auth = await createAuth({
        db,
        masterKey: MASTER,
        publicUrl: PUBLIC,
        app: APP,
        scopes: { hook: SCOPES.hook },
        protect: PROTECT,
      })
      expect(await auth.store.authenticateBearer(peer.key)).toBeNull()
      expect((await auth.store.listKeys())[0]?.status).toBe("disabled")
      const app = new Hono<AuthEnv>()
      useAuth(app, auth)
      app.get("/peer/v1/status", (c) => c.json({ reached: true }))
      expect((await app.fetch(request("/peer/v1/status"))).status).toBe(401)
    })

    test("must lie inside /api, /mcp or a protected prefix", async () => {
      const db = await database()
      await expect(
        createAuth({ db, masterKey: MASTER, publicUrl: PUBLIC, app: APP, scopes: SCOPES }),
      ).rejects.toThrow("add its prefix to protect")
    })

    test("a table with a bad rule is refused when auth is set up", async () => {
      const db = await database()
      const setUp = (scopes: Record<string, readonly { methods: never[]; path: string }[]>) =>
        createAuth({ db, masterKey: MASTER, publicUrl: PUBLIC, app: APP, scopes })
      await expect(setUp({ admin: [{ methods: [], path: "/access/*" }] })).rejects.toThrow(
        "no app scope may name /access",
      )
    })
  })

  describe("the principal", () => {
    test("reaches the app's handlers with its scope", async () => {
      const { app, appKey } = await setup()
      const { key: peer } = await appKey("peer")
      const response = await app.fetch(request("/peer/v1/status", { bearer: peer }))
      expect(await response.json()).toEqual({ scope: "peer" })
    })
  })

  describe("issueKey", () => {
    test("returns the key once, with its sign-in link, and stores only its hash", async () => {
      const { app, store } = await setup()
      const signIn = await app.fetch(form("/login", undefined, { key: MASTER }))
      const cookie = sessionCookieOf(signIn) ?? ""
      const issued = await app.fetch(form("/api/keys", cookie, { name: "phone", scope: "write" }))
      expect(issued.status).toBe(201)
      const body = (await issued.json()) as {
        id: string
        key: string
        prefix: string
        link: string
      }
      expect(body.key).toMatch(/^test_[A-Za-z0-9_-]{43}$/)
      expect(body.link).toBe(`${PUBLIC.origin}/login#key=${body.key}`)
      const bearerOnly = await app.fetch(form("/api/keys", cookie, { name: "peer", scope: "peer" }))
      expect(await bearerOnly.json()).toMatchObject({ ok: true, link: null })
      expect(body.key.startsWith(body.prefix)).toBe(true)

      const rows = await (
        await database()
      ).all<Record<string, unknown>>(sql`SELECT * FROM access_keys`)
      expect(rows).toHaveLength(2)
      expect(JSON.stringify(rows)).not.toContain(body.key.slice("test_".length))
      expect(JSON.stringify(await store.listKeys())).not.toContain(body.key)
      const page = await (await app.fetch(request("/access", { cookie }))).text()
      expect(page).not.toContain(body.key)
      expect((await app.fetch(request("/api/status", { bearer: body.key }))).status).toBe(200)
    })

    test("refuses an expiry that is not a valid date, and stores nothing", async () => {
      const db = await database()
      const auth = await createAuth({ db, masterKey: MASTER, publicUrl: PUBLIC, app: APP })
      const issued = await issueKey(auth, {
        name: "phone",
        scope: "read",
        expiresAt: new Date("not a date"),
      })
      expect(issued).toMatchObject({ ok: false, problem: expect.stringContaining("valid date") })
      expect(await auth.store.listKeys()).toEqual([])
    })

    test("refuses a scope the app does not have", async () => {
      const { app, store } = await setup()
      const signIn = await app.fetch(form("/login", undefined, { key: MASTER }))
      const cookie = sessionCookieOf(signIn) ?? ""
      const refused = await app.fetch(form("/api/keys", cookie, { name: "x", scope: "admin" }))
      expect(refused.status).toBe(400)
      expect(await store.listKeys()).toEqual([])
    })
  })

  describe("requireMaster", () => {
    test("refuses a session opened with an issued key, Bearer keys, and no credentials", async () => {
      const { app, key, appKey } = await setup()
      const writer = await key("write")
      const browser = sessionCookieOf(
        await app.fetch(form("/login", undefined, { key: writer.key })),
      )
      const fields = { name: "x", scope: "read" }

      const bySession = await app.fetch(form("/api/keys", browser ?? "", fields))
      expect(bySession.status).toBe(403)
      expect(await errorCode(bySession)).toBe("forbidden")
      // The `keys` scope's rule reaches the route, so the guard is what refuses it.
      for (const bearer of [writer.key, (await appKey("keys")).key]) {
        const byBearer = await app.fetch(
          request("/api/keys", { method: "POST", bearer, body: new URLSearchParams(fields) }),
        )
        expect(byBearer.status).toBe(403)
      }
      const anonymous = await app.fetch(form("/api/keys", undefined, fields))
      expect(anonymous.status).toBe(401)
    })
  })

  describe("revokeKey", () => {
    test("ends every session the key opened", async () => {
      const { app } = await setup()
      const master = sessionCookieOf(await app.fetch(form("/login", undefined, { key: MASTER })))
      const issued = (await (
        await app.fetch(form("/api/keys", master ?? "", { name: "laptop", scope: "read" }))
      ).json()) as { id: string; key: string }
      const laptop = sessionCookieOf(
        await app.fetch(form("/login", undefined, { key: issued.key })),
      )
      expect((await app.fetch(request("/api/status", { cookie: laptop ?? "" }))).status).toBe(200)

      const revoked = await app.fetch(form(`/api/keys/${issued.id}/revoke`, master ?? "", {}))
      expect(await revoked.json()).toEqual({ revoked: true })
      expect((await app.fetch(request("/api/status", { cookie: laptop ?? "" }))).status).toBe(401)
      expect((await app.fetch(request("/api/status", { bearer: issued.key }))).status).toBe(401)
      expect((await app.fetch(request("/api/status", { cookie: master ?? "" }))).status).toBe(200)
    })
  })

  describe("last-used writes", () => {
    test("are skipped for a key used within the interval, and made after it", async () => {
      const db = await database()
      let updates = 0
      // The real database, counting the update statements the store starts.
      const counting = new Proxy(db, {
        get(target, property, receiver) {
          const value: unknown = Reflect.get(target, property, receiver)
          if (property === "update" && typeof value === "function") {
            return (...args: unknown[]) => {
              updates += 1
              return Reflect.apply(value, target, args)
            }
          }
          return typeof value === "function" ? value.bind(target) : value
        },
      })
      const { app, key, clock, store } = await authTestApp(counting)
      const { key: reader } = await key("read")
      const call = () => app.fetch(request("/api/status", { bearer: reader }))

      expect((await call()).status).toBe(200)
      expect(updates).toBe(1)
      clock.now += TOUCH_INTERVAL_MS - 1
      await call()
      await call()
      expect(updates).toBe(1)
      clock.now += 1
      await call()
      expect(updates).toBe(2)
      expect((await store.listKeys())[0]?.lastUsedAt).toBe(new Date(clock.now).toISOString())
    })
  })

  describe("createAuth", () => {
    test("refuses a master key that could never be signed in with, as readAuthConfig does", async () => {
      const db = await database()
      const setUp = (masterKey: string) =>
        createAuth({ db, masterKey, publicUrl: PUBLIC, app: APP })
      await expect(setUp(`${MASTER}\n`)).rejects.toThrow("line break")
      await expect(setUp("x".repeat(AUTH_FORM_LIMIT))).rejects.toThrow(
        `fits ${AUTH_FORM_LIMIT} bytes`,
      )
      await expect(setUp(`${MASTER} with spaces`)).resolves.toBeDefined()
    })
  })
}
