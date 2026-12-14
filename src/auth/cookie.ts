/**
 * The session cookie (app standard, "Sessions"): `__Host-session`, HttpOnly,
 * Secure, SameSite=Lax, path `/`, no domain. It carries the session id; the
 * database holds only its HMAC.
 */

import type { Context } from "hono"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"

export { SESSION_COOKIE } from "./config.ts"

/** With Hono's `host` prefix this is the `__Host-session` cookie. */
const NAME = "session"

export function readSessionCookie(c: Context): string | undefined {
  return getCookie(c, NAME, "host")
}

export function setSessionCookie(c: Context, secret: string, expiresAt: Date, now: Date): void {
  setCookie(c, NAME, secret, {
    prefix: "host",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
    maxAge: Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000)),
  })
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, NAME, {
    prefix: "host",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "Lax",
  })
}
