/**
 * The auth module's cryptography (app standard, "Storage and rotation"). Web
 * Crypto only, so it runs unchanged on Workers and on Node.
 *
 * Three HMAC keys are derived from `MASTER_KEY` with HKDF, one per purpose.
 * Nothing secret is stored: issued keys and session ids are kept as HMACs under
 * their purpose key, so the master key acts as a pepper, and after a rotation
 * no stored hash matches. Each row records the master fingerprint it was made
 * under, which is how rows from an earlier master key are shown as inactive.
 */

export const MASTER_KEY_MIN_LENGTH = 32

/**
 * An app's name as issued keys carry it (`<app>_`): lowercase letters and
 * digits, with single hyphens between them, at most 32 characters.
 */
const APP_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const APP_NAME_MAX_LENGTH = 32

/** Whether `name` can be an app's name in its keys, Bearer realm and pages. */
export function isAppName(name: string): boolean {
  return name.length <= APP_NAME_MAX_LENGTH && APP_NAME.test(name)
}

/**
 * The start of every issued key: the app's name and `_`, so secret scanners can
 * find a leaked one. Throws for a name `isAppName` refuses.
 */
export function keyPrefixOf(app: string): string {
  if (!isAppName(app)) {
    throw new RangeError(
      `The app's name must be lowercase letters and digits with single hyphens, at most ${APP_NAME_MAX_LENGTH} characters; got ${JSON.stringify(app)}.`,
    )
  }
  return `${app}_`
}

/** Random characters of an issued key kept for display, after its prefix. */
const DISPLAY_CHARACTERS = 6

const PURPOSES = ["access-keys", "sessions", "fingerprint"] as const
type Purpose = (typeof PURPOSES)[number]

export interface AuthKeys {
  /** HMAC key for issued keys and the master key itself. */
  readonly accessKeys: CryptoKey
  /** HMAC key for session ids. */
  readonly sessions: CryptoKey
  /** Identifies the master key the rows were made under; safe to store. */
  readonly fingerprint: string
  /** `HMAC(accessKeys, MASTER_KEY)`, to recognise the master key at sign-in. */
  readonly masterHash: Uint8Array<ArrayBuffer>
}

const encoder = new TextEncoder()

/**
 * Derives the purpose keys. Throws for a master key shorter than 32 characters;
 * the configuration refuses one before this is reached.
 */
export async function deriveAuthKeys(masterKey: string): Promise<AuthKeys> {
  if (masterKey.length < MASTER_KEY_MIN_LENGTH) {
    throw new RangeError(`MASTER_KEY must be at least ${MASTER_KEY_MIN_LENGTH} characters.`)
  }
  const material = await crypto.subtle.importKey("raw", encoder.encode(masterKey), "HKDF", false, [
    "deriveKey",
  ])
  const derive = (purpose: Purpose) =>
    crypto.subtle.deriveKey(
      // The master key is long and random, so it needs no salt (RFC 5869 §3.1);
      // `info` separates the purposes.
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encoder.encode(purpose) },
      material,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign", "verify"],
    )
  const [accessKeys, sessions, fingerprintKey] = await Promise.all(PURPOSES.map(derive))
  if (accessKeys === undefined || sessions === undefined || fingerprintKey === undefined) {
    throw new Error("HKDF derived fewer keys than purposes.")
  }
  const fingerprint = base64url(await hmac(fingerprintKey, "master")).slice(0, 22)
  return { accessKeys, sessions, fingerprint, masterHash: await hmac(accessKeys, masterKey) }
}

export async function hmac(key: CryptoKey, value: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)))
}

/** The stored form of an issued key or session id: its HMAC, base64url. */
export async function hashSecret(key: CryptoKey, secret: string): Promise<string> {
  return base64url(await hmac(key, secret))
}

/** Whether `candidate` is the master key. Constant time: HMAC verification. */
export function isMasterKey(keys: AuthKeys, candidate: string): Promise<boolean> {
  return crypto.subtle.verify("HMAC", keys.accessKeys, keys.masterHash, encoder.encode(candidate))
}

/** 32 random bytes, base64url: a session id or the secret part of an issued key. */
export function randomSecret(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

export interface IssuedKey {
  /** `<app>_<32 random bytes, base64url>`. Shown once; never stored. */
  readonly key: string
  /** The start of the key, for telling keys apart on the Access page. */
  readonly prefix: string
}

/** A new issued key under `keyPrefix`, from `keyPrefixOf`. */
export function mintKey(keyPrefix: string): IssuedKey {
  const secret = randomSecret()
  return {
    key: `${keyPrefix}${secret}`,
    prefix: `${keyPrefix}${secret.slice(0, DISPLAY_CHARACTERS)}`,
  }
}

const SECRET = /^[A-Za-z0-9_-]{43}$/

/** Whether a string has the shape of an issued key under `keyPrefix`, before anything is hashed. */
export function looksLikeIssuedKey(keyPrefix: string, value: string): boolean {
  return value.startsWith(keyPrefix) && SECRET.test(value.slice(keyPrefix.length))
}

export function base64url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}
