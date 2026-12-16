/**
 * The app contract's middleware for every request (app standard, "App
 * contract"). Web APIs and Hono only, so a Worker and the Node entry point run
 * the same code.
 *
 * Order matters, and an app registers them in this order before its own
 * routes:
 *
 * 1. The request log, if the app keeps one, so refused requests are logged too.
 * 2. `frameAncestorsNone()`, so every response carries the frame policy, errors
 *    included.
 * 3. `GET /healthz`, before the Host check: orchestrator probes address the
 *    process by IP rather than by the public name, and it reveals nothing but
 *    readiness.
 * 4. `hostCheck()`. Everything after it answers only the app's own name.
 * 5. The app's body limits (`bodyLimitOf`), so an oversized body is refused
 *    unread.
 * 6. `useAuth()` from `/auth`, under `AUTH=keys`.
 * 7. The app's routes.
 */

import type { MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"

import { type HostPolicy, isAllowedHost } from "./host.ts"

/** The JSON body of every refusal: a stable code and a sentence for people. */
export interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string }
}

export function errorBody(code: string, message: string): ErrorBody {
  return { error: { code, message } }
}

const FRAME_ANCESTORS = "frame-ancestors 'none'"

/**
 * `policy` with its `frame-ancestors` directive set to `'none'`, keeping every
 * other directive. No page of the app may be framed by another site. A header
 * holding several policies, joined by commas, has each of them rewritten.
 */
export function withFrameAncestorsNone(policy: string | null): string {
  return (policy ?? "")
    .split(",")
    .map((single) => {
      const directives = single
        .split(";")
        .map((directive) => directive.trim())
        .filter((directive) => directive !== "" && !/^frame-ancestors(\s|$)/i.test(directive))
      return [...directives, FRAME_ANCESTORS].join("; ")
    })
    .join(", ")
}

/** Sets `frame-ancestors 'none'` on every response, keeping the rest of its policy. */
export function frameAncestorsNone(): MiddlewareHandler {
  return async (c, next) => {
    await next()
    const policy = withFrameAncestorsNone(c.res.headers.get("content-security-policy"))
    try {
      c.res.headers.set("Content-Security-Policy", policy)
    } catch {
      // A response with immutable headers, such as `Response.redirect()` or a fetched one: a
      // copy. Hono's `c.res` setter copies the previous response's headers over the new one, so
      // the policy is set after the assignment, on the mutable copy it keeps.
      c.res = new Response(c.res.body, c.res)
      c.res.headers.set("Content-Security-Policy", policy)
    }
  }
}

/** Refuses with 403 a request whose `Host` does not name the app. */
export function hostCheck(policy: HostPolicy): MiddlewareHandler {
  return async (c, next) => {
    if (!isAllowedHost(c.req.header("host"), policy)) {
      return c.json(errorBody("host-not-allowed", "This host is not the app's public URL."), 403)
    }
    await next()
  }
}

/** Refuses with 413 a body larger than `maxSize` bytes, before it is read. */
export function bodyLimitOf(maxSize: number): MiddlewareHandler {
  return bodyLimit({
    maxSize,
    onError: (c) => c.json(errorBody("payload-too-large", "The request body is too large."), 413),
  })
}
