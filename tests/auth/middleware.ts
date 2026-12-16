/**
 * The auth module over HTTP: an app with `AUTH=keys`, a real database and a
 * controllable clock. Sessions are opened through the store here; the
 * sign-in page has its own tests.
 */

import { describe, expect, test } from "vite-plus/test"

import { TOUCH_INTERVAL_MS } from "../../src/auth/store.ts"
import type { AppDatabase } from "../../src/sqlite/index.ts"
import { errorCode as code } from "../../src/testing/auth.ts"
import { authTestApp, MASTER, PUBLIC, ROTATED, request } from "./app.ts"

/** The middleware's tests, on the database `database()` gives for the current test. */
export function middlewareTests(database: () => Promise<AppDatabase>): void {
  async function setup(master = MASTER) {
    return authTestApp(await database(), { master })
  }

  describe("without credentials", () => {
    test("the API answers 401 and pages send the browser to sign in", async () => {
      const { app } = await setup()
      const api = await app.fetch(request("/api/status"))
      expect(api.status).toBe(401)
      expect(api.headers.get("www-authenticate")).toContain("Bearer")
      expect(await code(api)).toBe("unauthenticated")

      const access = await app.fetch(request("/access"))
      expect(access.status).toBe(303)
      expect(access.headers.get("location")).toBe("/login")
      expect((await app.fetch(request("/healthz"))).status).toBe(200)
    })
  })

  describe("Bearer keys", () => {
    test("read allows safe methods only", async () => {
      const { app, key } = await setup()
      const { key: secret } = await key("read")
      expect((await app.fetch(request("/api/status", { bearer: secret }))).status).toBe(200)
      expect(
        (await app.fetch(request("/api/status", { method: "HEAD", bearer: secret }))).status,
      ).toBe(200)
      const post = await app.fetch(request("/api/status", { method: "POST", bearer: secret }))
      expect(post.status).toBe(403)
      expect(await code(post)).toBe("forbidden")
    })

    test("write allows every method on the API, and neither manages keys", async () => {
      const { app, key } = await setup()
      const { key: writer } = await key("write")
      // Allowed through to routing; there is no POST route yet.
      expect(
        (await app.fetch(request("/api/status", { method: "POST", bearer: writer }))).status,
      ).toBe(404)
      expect((await app.fetch(request("/access", { bearer: writer }))).status).toBe(403)
    })

    test("an unknown key, or the master key, is refused without falling back to the cookie", async () => {
      const { app, session } = await setup()
      const { secret } = await session(MASTER)
      for (const bearer of [MASTER, "test_unknown", "x"]) {
        const response = await app.fetch(request("/api/status", { bearer, cookie: secret }))
        expect(response.status).toBe(401)
        expect(await code(response)).toBe("invalid-key")
      }
    })

    test("are not subject to the CSRF check", async () => {
      const { app, key } = await setup()
      const { key: writer } = await key("write")
      const response = await app.fetch(
        request("/api/status", {
          method: "POST",
          bearer: writer,
          headers: {
            origin: "https://evil.example",
            "content-type": "application/x-www-form-urlencoded",
          },
        }),
      )
      expect(response.status).toBe(404)
    })
  })

  describe("sessions", () => {
    test("carry the opening key's scope; key management needs the master key", async () => {
      const { app, key, session } = await setup()
      const reader = await session((await key("read")).key)
      const master = await session(MASTER)

      const mine = await app.fetch(request("/api/session", { cookie: reader.secret }))
      expect(await mine.json()).toEqual({
        auth: "keys",
        name: "read-key",
        scope: "read",
        master: false,
      })
      expect((await app.fetch(request("/access", { cookie: reader.secret }))).status).toBe(403)

      const owner = await app.fetch(request("/api/session", { cookie: master.secret }))
      expect(await owner.json()).toEqual({
        auth: "keys",
        name: "master",
        scope: null,
        master: true,
      })
      // Allowed through to routing; the Access page arrives with the pages.
      expect((await app.fetch(request("/access", { cookie: master.secret }))).status).not.toBe(403)
    })

    test("an encoded path is judged by the path the router matches", async () => {
      const { app, key } = await setup()
      const { key: writer } = await key("write")
      expect((await app.fetch(request("/%61ccess", { bearer: writer }))).status).toBe(403)
      expect((await app.fetch(request("/%61pi/status"))).status).toBe(401)
    })

    test("a session that is no longer valid is cleared and treated as none", async () => {
      const { app, store, key, session } = await setup()
      const phone = await key("write")
      const opened = await session(phone.key)
      expect((await app.fetch(request("/api/status", { cookie: opened.secret }))).status).toBe(200)

      await store.revokeKey(phone.id)
      const after = await app.fetch(request("/api/status", { cookie: opened.secret }))
      expect(after.status).toBe(401)
      expect(after.headers.get("set-cookie")).toContain("__Host-session=;")
    })

    test("use extends the cookie, which is __Host-, HttpOnly, Secure and SameSite=Lax", async () => {
      const { app, clock, session } = await setup()
      const { secret } = await session(MASTER)
      clock.now += TOUCH_INTERVAL_MS
      const response = await app.fetch(request("/api/status", { cookie: secret }))
      const cookie = response.headers.get("set-cookie") ?? ""
      expect(cookie?.startsWith(`__Host-session=${secret};`)).toBe(true)
      for (const attribute of ["Max-Age=7776000", "Path=/", "HttpOnly", "Secure", "SameSite=Lax"]) {
        expect(cookie).toContain(attribute)
      }
      expect(cookie).not.toContain("Domain")
    })

    test("a rotated master key ends every session and key", async () => {
      const before = await setup(MASTER)
      const { key: phone } = await before.key("write")
      const { secret } = await before.session(MASTER)
      const after = await setup(ROTATED)
      expect((await after.app.fetch(request("/api/status", { bearer: phone }))).status).toBe(401)
      expect((await after.app.fetch(request("/api/status", { cookie: secret }))).status).toBe(401)
    })
  })

  describe("CSRF", () => {
    const form = { "content-type": "application/x-www-form-urlencoded" }

    test("refuses a cookie-authenticated form post from another origin", async () => {
      const { app, session } = await setup()
      const { secret } = await session(MASTER)
      const send = (headers: Record<string, string>) =>
        app.fetch(request("/api/status", { method: "POST", cookie: secret, headers, body: "a=1" }))

      const crossSite = await send({ ...form, origin: "https://evil.example" })
      expect(crossSite.status).toBe(403)
      expect(await code(crossSite)).toBe("cross-site")
      expect((await send(form)).status).toBe(403)

      expect((await send({ ...form, origin: PUBLIC.origin })).status).toBe(404)
      expect((await send({ ...form, "sec-fetch-site": "same-origin" })).status).toBe(404)
    })

    test("applies to unsafe requests without credentials too, such as signing in", async () => {
      const { app } = await setup()
      const response = await app.fetch(
        request("/login", { method: "POST", headers: { ...form, origin: "https://evil.example" } }),
      )
      expect(response.status).toBe(403)
    })
  })

  describe("the SPA's files", () => {
    test("are public, and carry the renewed session cookie", async () => {
      const { app, clock, session } = await authTestApp(await database(), { shell: true })
      expect((await app.fetch(request("/bikes"))).status).toBe(200)

      const opened = await session(MASTER)
      clock.now += TOUCH_INTERVAL_MS
      const response = await app.fetch(request("/", { cookie: opened.secret }))
      expect(response.status).toBe(200)
      expect(response.headers.get("set-cookie")?.startsWith("__Host-session=")).toBe(true)
    })
  })
}
