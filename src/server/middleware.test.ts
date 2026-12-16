import { createServer, type Server } from "node:http"

import { Hono } from "hono"
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test"

import type { HostPolicy } from "./host.ts"
import { errorBody, frameAncestorsNone, hostCheck, withFrameAncestorsNone } from "./middleware.ts"

const PUBLIC = new URL("https://app.example.test")

/** An app in the order `middleware.ts` gives, with one route and a probe that may fail. */
function app(host: HostPolicy = { publicUrl: PUBLIC, allowLoopback: false }, ready = () => true) {
  const instance = new Hono()
  instance.use(frameAncestorsNone())
  instance.get("/healthz", (c) => (ready() ? c.text("ok") : c.text("starting", 503)))
  instance.use(hostCheck(host))
  instance.get("/api/status", (c) => c.json({ status: "ok" }))
  instance.notFound((c) => c.json(errorBody("not-found", "No such route."), 404))
  return instance
}

function get(path: string, host: string | null) {
  const headers = new Headers()
  if (host !== null) headers.set("host", host)
  return new Request(`http://internal${path}`, { headers })
}

describe("the Host check", () => {
  test("answers the public host and refuses any other", async () => {
    const instance = app()
    expect((await instance.fetch(get("/api/status", "app.example.test"))).status).toBe(200)
    const refused = await instance.fetch(get("/api/status", "evil.example"))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: { code: "host-not-allowed" } })
    expect((await instance.fetch(get("/api/status", "127.0.0.1:3000"))).status).toBe(403)
    expect((await instance.fetch(get("/api/status", null))).status).toBe(403)
  })

  test("accepts loopback names when listening on loopback", async () => {
    const instance = app({ publicUrl: new URL("http://127.0.0.1:3000"), allowLoopback: true })
    for (const host of ["127.0.0.1:3000", "localhost:41234", "[::1]:3000"]) {
      expect((await instance.fetch(get("/api/status", host))).status).toBe(200)
    }
    expect((await instance.fetch(get("/api/status", "rebound.example:3000"))).status).toBe(403)
  })

  test("does not apply to /healthz, which probes reach by pod address", async () => {
    expect((await app().fetch(get("/healthz", "10.42.0.17:3000"))).status).toBe(200)
  })
})

describe("framing", () => {
  const FRAME = "frame-ancestors 'none'"

  test("API, not-found and failed responses refuse to be framed", async () => {
    const instance = app(undefined, () => {
      throw new Error("probe failed")
    })
    for (const [path, status] of [
      ["/api/status", 200],
      ["/api/nope", 404],
      ["/healthz", 500],
    ] as const) {
      const response = await instance.fetch(get(path, "app.example.test"))
      expect(response.status).toBe(status)
      expect(response.headers.get("content-security-policy")).toBe(FRAME)
    }
    const refused = await instance.fetch(get("/api/status", "evil.example"))
    expect(refused.headers.get("content-security-policy")).toBe(FRAME)
  })

  test("a policy a response already has keeps its other directives", () => {
    expect(withFrameAncestorsNone(null)).toBe(FRAME)
    expect(withFrameAncestorsNone("default-src 'self'; frame-ancestors https://a.example;")).toBe(
      `default-src 'self'; ${FRAME}`,
    )
    expect(withFrameAncestorsNone("frame-ancestors 'self', default-src 'none'")).toBe(
      `${FRAME}, default-src 'none'; ${FRAME}`,
    )
  })

  test("applies to a response whose headers cannot change, such as a redirect", async () => {
    const instance = new Hono()
    instance.use(frameAncestorsNone())
    instance.get("/away", () => Response.redirect("https://app.example.test/elsewhere", 302))
    const response = await instance.fetch(new Request("https://app.example.test/away"))
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("https://app.example.test/elsewhere")
    expect(response.headers.get("content-security-policy")).toBe(FRAME)
  })

  test("adds to the policy a handler sets on its own response", async () => {
    const instance = new Hono()
    instance.use(frameAncestorsNone())
    instance.get("/page", (c) => {
      c.header("Content-Security-Policy", "default-src 'self'; frame-ancestors *")
      return c.text("page")
    })
    const response = await instance.fetch(new Request("https://app.example.test/page"))
    expect(response.headers.get("content-security-policy")).toBe(`default-src 'self'; ${FRAME}`)
  })

  describe("on a fetched response, whose headers cannot change", () => {
    // A fetched response is the one kind that is immutable and can carry its own policy.
    let upstream: Server
    let origin: string

    beforeAll(async () => {
      upstream = createServer((request, response) => {
        const policy =
          request.url === "/framed"
            ? "default-src 'self'; frame-ancestors https://a.example"
            : "default-src 'self'"
        response.writeHead(200, {
          "content-type": "text/plain",
          "content-security-policy": policy,
          "x-upstream": "yes",
        })
        response.end("from upstream")
      })
      await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve))
      const address = upstream.address()
      if (address === null || typeof address === "string") throw new Error("no port")
      origin = `http://127.0.0.1:${address.port}`
    })

    afterAll(() => new Promise<void>((resolve) => upstream.close(() => resolve())))

    function proxy() {
      const instance = new Hono()
      instance.use(frameAncestorsNone())
      instance.get("/*", (c) => fetch(`${origin}${c.req.path}`))
      return instance
    }

    test("keeps its policy and adds the frame policy", async () => {
      const response = await proxy().fetch(new Request("https://app.example.test/plain"))
      expect(response.status).toBe(200)
      expect(response.headers.get("content-security-policy")).toBe(`default-src 'self'; ${FRAME}`)
      expect(response.headers.get("x-upstream")).toBe("yes")
      expect(await response.text()).toBe("from upstream")
    })

    test("replaces a frame-ancestors directive it already has", async () => {
      const response = await proxy().fetch(new Request("https://app.example.test/framed"))
      expect(response.headers.get("content-security-policy")).toBe(`default-src 'self'; ${FRAME}`)
    })
  })
})
