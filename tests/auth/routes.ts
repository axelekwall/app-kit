/**
 * Sign-in, sign-out and the Access page over HTTP, as a browser on the app's
 * own pages would use them.
 */

import { sql } from "drizzle-orm"
import { describe, expect, test } from "vite-plus/test"

import { AUTH_FORM_LIMIT } from "../../src/auth/config.ts"
import type { AppDatabase } from "../../src/sqlite/index.ts"
import { errorCode, sessionCookieOf } from "../../src/testing/auth.ts"
import { authTestApp, MASTER, PUBLIC, request } from "./app.ts"

/** The routes' tests, on the database `database()` gives for the current test. */
export function routesTests(database: () => Promise<AppDatabase>): void {
  async function setup() {
    return authTestApp(await database())
  }

  type App = Awaited<ReturnType<typeof setup>>["app"]

  async function signIn(app: App, key: string): Promise<{ response: Response; cookie: string }> {
    const response = await app.fetch(
      request("/login", { method: "POST", body: new URLSearchParams({ key }) }),
    )
    return { response, cookie: sessionCookieOf(response) ?? "" }
  }

  function post(path: string, cookie: string, fields: Record<string, string> = {}) {
    return request(path, { method: "POST", cookie, body: new URLSearchParams(fields) })
  }

  describe("the sign-in page", () => {
    test("is a form with one key field and the #key= link handling, never cached", async () => {
      const { app } = await setup()
      const response = await app.fetch(request("/login"))
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'")
      const html = await response.text()
      expect(html.startsWith("<!doctype html>")).toBe(true)
      expect(html).toContain('name="key"')
      expect(html).toContain("history.replaceState")
    })

    test("refuses a key that is not valid, and sets no cookie", async () => {
      const { app } = await setup()
      const { response, cookie } = await signIn(app, "test_nope")
      expect(response.status).toBe(401)
      expect(cookie).toBe("")
      expect(await response.text()).toContain("That key is not valid")
    })

    test("signs the master key in to the Access page, and keys in to the app", async () => {
      const { app, key } = await setup()
      const master = await signIn(app, MASTER)
      expect(master.response.status).toBe(303)
      expect(master.response.headers.get("location")).toBe("/access")
      expect(master.cookie).not.toBe("")

      const phone = await signIn(app, (await key("read", "phone")).key)
      expect(phone.response.headers.get("location")).toBe("/")
      const session = await app.fetch(request("/api/session", { cookie: phone.cookie }))
      expect(await session.json()).toMatchObject({ name: "phone", scope: "read" })
    })

    test("signing in again replaces the browser's earlier session", async () => {
      const { app, store } = await setup()
      const first = await signIn(app, MASTER)
      const second = await app.fetch(
        request("/login", {
          method: "POST",
          cookie: first.cookie,
          body: new URLSearchParams({ key: MASTER }),
        }),
      )
      expect(sessionCookieOf(second)).not.toBe(first.cookie)
      expect(await store.listSessions()).toHaveLength(1)
    })
  })

  describe("the submitted key", () => {
    test("is the master key exactly as configured, whitespace included", async () => {
      const padded = ` ${MASTER} `
      const { app, key } = await authTestApp(await database(), { master: padded })
      expect((await signIn(app, padded)).response.status).toBe(303)
      expect((await signIn(app, MASTER)).response.status).toBe(401)
      // A pasted issued key with a trailing newline still works.
      expect((await signIn(app, `${(await key("read")).key}\n`)).response.status).toBe(303)
    })

    test("is refused with a 413 when the form is larger than the auth forms accept", async () => {
      const lines: string[] = []
      const { app } = await authTestApp(await database(), { log: (line) => lines.push(line) })
      const response = await app.fetch(
        request("/login", {
          method: "POST",
          body: new URLSearchParams({ key: "k".repeat(AUTH_FORM_LIMIT) }),
        }),
      )
      expect(response.status).toBe(413)
      expect(await errorCode(response)).toBe("payload-too-large")
      expect(sessionCookieOf(response)).toBeNull()
      expect(lines).toEqual([expect.stringMatching(/^POST \/login 413 \d+ms$/)])
    })
  })

  describe("signing out", () => {
    test("deletes the session and clears the cookie", async () => {
      const { app, store } = await setup()
      const { cookie } = await signIn(app, MASTER)
      const response = await app.fetch(post("/logout", cookie))
      expect(response.status).toBe(303)
      expect(response.headers.get("location")).toBe("/login")
      expect(response.headers.get("set-cookie")).toContain("__Host-session=;")
      expect(await store.listSessions()).toEqual([])
      expect((await app.fetch(request("/api/status", { cookie }))).status).toBe(401)
    })
  })

  describe("the Access page", () => {
    test("is refused to a session opened with an issued key", async () => {
      const { app, key } = await setup()
      const { cookie } = await signIn(app, (await key("write")).key)
      const response = await app.fetch(request("/access", { cookie }))
      expect(response.status).toBe(403)
      expect(await response.text()).toContain("needs a session opened with the master key")
    })

    test("creates a key and shows it once, as text, a sign-in link and a QR code", async () => {
      const { app } = await setup()
      const { cookie } = await signIn(app, MASTER)
      const created = await app.fetch(
        post("/access/keys", cookie, { name: "laptop", scope: "write", expires: "30" }),
      )
      expect(created.status).toBe(201)
      expect(created.headers.get("cache-control")).toBe("no-store")
      const html = await created.text()
      const key = /value="(test_[A-Za-z0-9_-]{43})"/.exec(html)?.[1] ?? ""
      expect(key).not.toBe("")
      expect(html).toContain(`value="${PUBLIC.origin}/login#key=${key}"`)
      expect(html).toContain("<svg")

      const later = await (await app.fetch(request("/access", { cookie }))).text()
      expect(later).toContain("laptop")
      expect(later).toContain("2026-11-20 12:00 UTC")
      expect(later).not.toContain(key)

      const signedIn = await signIn(app, key)
      expect(signedIn.response.headers.get("location")).toBe("/")
    })

    test("refuses a key without a name or with an unknown scope", async () => {
      const { app, store } = await setup()
      const { cookie } = await signIn(app, MASTER)
      for (const fields of [
        { name: " ", scope: "read", expires: "never" },
        { name: "x", scope: "admin", expires: "never" },
        { name: "x", scope: "read", expires: "5" },
      ]) {
        expect((await app.fetch(post("/access/keys", cookie, fields))).status).toBe(400)
      }
      expect(await store.listKeys()).toEqual([])
    })

    test("escapes what it shows", async () => {
      const { app } = await setup()
      const { cookie } = await signIn(app, MASTER)
      const created = await app.fetch(
        post("/access/keys", cookie, { name: "<b>x</b>", scope: "read", expires: "never" }),
      )
      const html = await created.text()
      expect(html).not.toContain("<b>x</b>")
      expect(html).toContain("&lt;b&gt;x&lt;/b&gt;")
    })

    test("revoking a key ends the sessions it opened", async () => {
      const { app, key } = await setup()
      const { cookie } = await signIn(app, MASTER)
      const phone = await key("write", "phone")
      const phoneBrowser = await signIn(app, phone.key)
      expect(
        (await app.fetch(request("/api/status", { cookie: phoneBrowser.cookie }))).status,
      ).toBe(200)

      const revoked = await app.fetch(post(`/access/keys/${phone.id}/revoke`, cookie))
      expect(revoked.status).toBe(303)
      expect(
        (await app.fetch(request("/api/status", { cookie: phoneBrowser.cookie }))).status,
      ).toBe(401)
      const html = await (await app.fetch(request("/access", { cookie }))).text()
      expect(html).toContain('class="status-revoked"')
    })

    test("lists open sessions and ends one", async () => {
      const { app, key, store } = await setup()
      const { cookie } = await signIn(app, MASTER)
      const phone = await signIn(app, (await key("read", "phone")).key)
      const html = await (await app.fetch(request("/access", { cookie }))).text()
      expect(html).toContain("(this one)")

      const phoneSession = (await store.listSessions()).find((row) => row.name === "phone")
      await app.fetch(post(`/access/sessions/${phoneSession?.id}/end`, cookie))
      expect((await app.fetch(request("/api/status", { cookie: phone.cookie }))).status).toBe(401)
      expect((await app.fetch(request("/api/status", { cookie }))).status).toBe(200)
    })

    test("deletes keys from an earlier master key on request", async () => {
      const before = await setup()
      await before.key("write", "old-phone")
      const after = await authTestApp(await database(), {
        master: "a-different-master-key-0123456789abcdef",
      })
      const { cookie } = await signIn(after.app, "a-different-master-key-0123456789abcdef")

      const page = await (await after.app.fetch(request("/access", { cookie }))).text()
      expect(page).toContain('class="status-inactive"')
      expect(page).toContain("Delete inactive")

      expect((await after.app.fetch(post("/access/inactive/delete", cookie))).status).toBe(303)
      expect(await after.store.listKeys()).toEqual([])
    })

    test("offers to delete sessions from an earlier master key when no such keys remain", async () => {
      const db = await database()
      const before = await setup()
      await signIn(before.app, MASTER)
      const rotated = "a-different-master-key-0123456789abcdef"
      const after = await authTestApp(db, { master: rotated })
      const { cookie } = await signIn(after.app, rotated)

      const page = await (await after.app.fetch(request("/access", { cookie }))).text()
      expect(page).toContain("1 session was made under an earlier master key.")
      expect(page).toContain("Delete inactive")

      expect((await after.app.fetch(post("/access/inactive/delete", cookie))).status).toBe(303)
      const rows = await db.all<{ count: number }>(sql`SELECT count(*) AS count FROM sessions`)
      expect(rows[0]?.count).toBe(1)
      const emptied = await (await after.app.fetch(request("/access", { cookie }))).text()
      expect(emptied).not.toContain("Delete inactive")
    })
  })
}
