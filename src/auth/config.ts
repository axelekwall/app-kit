/**
 * Whether auth is on, read from the app's settings (app standard, "App
 * contract"): `AUTH` (`keys`, the default, or `none`) and `MASTER_KEY`. Every
 * problem is reported at once, naming the variable; the master key's value is
 * never repeated in a message.
 *
 * `AUTH=none` is accepted only when `dev` is true. On Workers that is `cf dev`,
 * and the app says so from its Worker entry with Vite's build-time constants,
 * which a deployed build replaces with false:
 *
 * ```ts
 * const dev = import.meta.env.DEV && import.meta.env.MODE === "development"
 * ```
 *
 * The package cannot read them itself: it ships built, and an app's build does
 * not replace them inside it. Under `dev`, `none` is the default unless a
 * master key is set, since `cf dev` hands the Worker only the bindings its
 * configuration declares.
 *
 * `dev` is for the Workers dev server only. The standalone target's rule
 * (`none` only on a loopback `HOST`, with `keys` the default) belongs to its
 * Node entry point; passing `dev: true` for a loopback `HOST` would make `none`
 * the default there.
 */

import { MASTER_KEY_MIN_LENGTH } from "./crypto.ts"

/** The session cookie's name, as requests carry it. */
export const SESSION_COOKIE = "__Host-session"

/** The largest body the auth module's forms accept. A key is a few hundred bytes at most. */
export const AUTH_FORM_LIMIT: number = 4 * 1024

export type AuthMode = "keys" | "none"

export interface AuthSettings {
  readonly AUTH?: string | undefined
  readonly MASTER_KEY?: string | undefined
}

export interface ConfigProblem {
  readonly variable: string
  readonly message: string
}

export type AuthConfig =
  | { readonly mode: "keys"; readonly masterKey: string }
  | { readonly mode: "none" }

export type AuthConfigResult =
  | { readonly ok: true; readonly config: AuthConfig }
  | { readonly ok: false; readonly problems: readonly ConfigProblem[] }

/**
 * The auth mode and master key, or every problem with them. `dev` is true only
 * under the local dev server (see above).
 */
export function readAuthConfig(
  settings: AuthSettings,
  options: { dev: boolean },
): AuthConfigResult {
  const problems: ConfigProblem[] = []
  const masterKey = settings.MASTER_KEY ?? ""
  let mode: AuthMode = options.dev && masterKey === "" ? "none" : "keys"
  const rawAuth = settings.AUTH?.trim() ?? ""
  if (rawAuth !== "") {
    if (rawAuth === "keys" || rawAuth === "none") mode = rawAuth
    else
      problems.push({ variable: "AUTH", message: `expected "keys" or "none", got "${rawAuth}".` })
  }
  if (mode === "none" && !options.dev) {
    problems.push({
      variable: "AUTH",
      message: `"none" is accepted only under the local dev server (vp run dev). Set MASTER_KEY and AUTH=keys.`,
    })
  }
  if (mode === "keys") {
    const problem = checkMasterKey(masterKey)
    if (problem !== null) problems.push(problem)
  }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, config: mode === "keys" ? { mode, masterKey } : { mode } }
}

/**
 * The problem with the master key `AUTH=keys` needs, or null. `createAuth`
 * applies it too, for an app that passes a key without `readAuthConfig`.
 */
export function checkMasterKey(masterKey: string): ConfigProblem | null {
  if (masterKey === "") {
    return {
      variable: "MASTER_KEY",
      message: `required when AUTH=keys: at least ${MASTER_KEY_MIN_LENGTH} characters, e.g. from \`openssl rand -base64 32\`. For local development without auth, vp run dev runs with AUTH=none.`,
    }
  }
  if (masterKey.length < MASTER_KEY_MIN_LENGTH) {
    return {
      variable: "MASTER_KEY",
      message: `expected at least ${MASTER_KEY_MIN_LENGTH} characters, got ${masterKey.length}.`,
    }
  }
  // The sign-in page's password field drops line breaks, so such a key could never be typed in.
  if (/[\r\n]/.test(masterKey)) {
    return { variable: "MASTER_KEY", message: "expected one line, got a line break in it." }
  }
  // A longer key could never be submitted: the sign-in form's body limit refuses it first.
  const formLength = new URLSearchParams({ key: masterKey }).toString().length
  if (formLength > AUTH_FORM_LIMIT) {
    return {
      variable: "MASTER_KEY",
      message: `expected a key whose sign-in form body fits ${AUTH_FORM_LIMIT} bytes, got ${formLength} bytes.`,
    }
  }
  return null
}
