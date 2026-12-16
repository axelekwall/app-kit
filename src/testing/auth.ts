/**
 * Helpers for an app's tests of routes behind `/auth`: requests as a browser on
 * the app's own pages or a script would send them, and what to read back from
 * the responses. Web APIs only.
 */

// The settings module, not the cookie's: this one imports no Hono, which an app may not install.
import { SESSION_COOKIE } from "../auth/config.ts"

/** A master key for tests: long enough, and never one an app runs with. */
export const TEST_MASTER_KEY = "master-key-for-tests-0123456789abcdef"

export interface Send {
  readonly method?: string
  /** An issued key, sent as `Authorization: Bearer`. */
  readonly bearer?: string
  /** A session id, sent as the session cookie. */
  readonly cookie?: string
  readonly headers?: Record<string, string>
  readonly body?: string | URLSearchParams
}

/**
 * A request to `path` under the app's public URL, with its `Host` unless
 * `headers` names another, in any case. A form body is sent with the app's
 * own `Origin`, as a same-origin browser would.
 */
export function authRequest(publicUrl: URL, path: string, send: Send = {}): Request {
  const headers = new Headers(send.headers)
  if (!headers.has("host")) headers.set("host", publicUrl.host)
  if (send.bearer !== undefined) headers.set("authorization", `Bearer ${send.bearer}`)
  if (send.cookie !== undefined) headers.set("cookie", `${SESSION_COOKIE}=${send.cookie}`)
  if (send.body instanceof URLSearchParams && !headers.has("origin")) {
    headers.set("origin", publicUrl.origin)
  }
  return new Request(`${publicUrl.origin}${path}`, {
    method: send.method ?? "GET",
    headers,
    ...(send.body === undefined ? {} : { body: send.body }),
  })
}

/** The `error.code` of a JSON refusal. */
export async function errorCode(response: Response): Promise<string | undefined> {
  const body = (await response.json()) as { error?: { code?: string } }
  return body.error?.code
}

/** The session id a response set in the session cookie; null when none, or when it cleared it. */
export function sessionCookieOf(response: Response): string | null {
  for (const cookie of response.headers.getSetCookie()) {
    if (!cookie.startsWith(`${SESSION_COOKIE}=`)) continue
    const value = cookie.slice(SESSION_COOKIE.length + 1).split(";")[0] ?? ""
    return value === "" ? null : value
  }
  return null
}
