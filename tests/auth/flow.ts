/**
 * The whole auth flow over HTTP as an owner goes through it: sign in with the
 * master key, issue keys on the Access page, use them, revoke one, then run
 * under a new master key and clean up what the old one left.
 */

import { expect, test } from "vite-plus/test"

import type { AppDatabase } from "../../src/sqlite/index.ts"
import { sessionCookieOf } from "../../src/testing/auth.ts"
import { authTestApp, request } from "./app.ts"

const FIRST_MASTER = "first-master-key-for-the-flow-0123456789"
const SECOND_MASTER = "second-master-key-for-the-flow-0123456789"

async function startApp(db: AppDatabase, masterKey: string) {
  const { app } = await authTestApp(db, { master: masterKey })
  const send = (path: string, init: { cookie?: string; bearer?: string; form?: object } = {}) =>
    app.fetch(
      request(path, {
        ...(init.cookie === undefined ? {} : { cookie: init.cookie }),
        ...(init.bearer === undefined ? {} : { bearer: init.bearer }),
        ...(init.form === undefined
          ? {}
          : {
              method: "POST",
              body: new URLSearchParams(init.form as Record<string, string>),
            }),
      }),
    )
  const signIn = async (key: string) => {
    const response = await send("/login", { form: { key } })
    return { response, cookie: sessionCookieOf(response) ?? "" }
  }
  return { send, signIn }
}

async function createKey(app: Awaited<ReturnType<typeof startApp>>, cookie: string, scope: string) {
  const response = await app.send("/access/keys", {
    cookie,
    form: { name: `${scope}-device`, scope, expires: "never" },
  })
  expect(response.status).toBe(201)
  const html = await response.text()
  return /value="(test_[A-Za-z0-9_-]{43})"/.exec(html)?.[1] ?? ""
}

/** The flow's test, on the database `database()` gives for the current test. */
export function flowTests(database: () => Promise<AppDatabase>): void {
  test("keys, sessions, revocation and a master-key rotation", async () => {
    const db = await database()
    const first = await startApp(db, FIRST_MASTER)
    const master = await first.signIn(FIRST_MASTER)
    expect(master.response.status).toBe(303)
    expect(master.response.headers.get("location")).toBe("/access")

    const reader = await createKey(first, master.cookie, "read")
    const writer = await createKey(first, master.cookie, "write")

    // Scopes over Bearer.
    expect((await first.send("/api/status", { bearer: reader })).status).toBe(200)
    expect((await first.send("/api/status", { bearer: reader, form: {} })).status).toBe(403)
    expect((await first.send("/access", { bearer: writer })).status).toBe(403)

    // A browser signed in with the writer key, until the key is revoked.
    const browser = await first.signIn(writer)
    expect((await first.send("/api/session", { cookie: browser.cookie })).status).toBe(200)
    const page = await (await first.send("/access", { cookie: master.cookie })).text()
    const writerId = /data-key-id="([^"]+)"><td>write-device</.exec(page)?.[1] ?? ""
    const revoked = await first.send(`/access/keys/${writerId}/revoke`, {
      cookie: master.cookie,
      form: {},
    })
    expect(revoked.status).toBe(303)
    expect((await first.send("/api/session", { cookie: browser.cookie })).status).toBe(401)
    expect((await first.send("/api/status", { bearer: writer })).status).toBe(401)

    // A new master key: nothing from the old one works, and it shows as inactive.
    const second = await startApp(db, SECOND_MASTER)
    expect((await second.send("/api/status", { bearer: reader })).status).toBe(401)
    expect((await second.send("/access", { cookie: master.cookie })).status).toBe(303)
    expect((await second.signIn(FIRST_MASTER)).response.status).toBe(401)

    const owner = await second.signIn(SECOND_MASTER)
    const before = await (await second.send("/access", { cookie: owner.cookie })).text()
    expect(before.match(/class="status-inactive"/g)).toHaveLength(2)
    await second.send("/access/inactive/delete", { cookie: owner.cookie, form: {} })
    const after = await (await second.send("/access", { cookie: owner.cookie })).text()
    expect(after).not.toContain('class="status-inactive"')
    expect(after).toContain("No keys yet.")
  })
}
