/**
 * Issued keys and sessions in the database (app standard, "Issued keys",
 * "Storage and rotation", "Sessions").
 *
 * Every write is one statement or one atomic batch, and every rule that could
 * race is part of the statement: a session is opened by an insert that
 * selects the key it names only while that key is active, so a key revoked at
 * the same moment cannot open one; revoking a key deletes its sessions in the
 * same batch. Nothing here reads, decides and then writes.
 *
 * A row is active only under the current master fingerprint. Rows made under
 * an earlier master key stay until the owner deletes them ("Delete inactive"),
 * so a typo in the deployed key costs nothing.
 */

import { and, desc, eq, exists, gt, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm"
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core"

import type { AppDatabase } from "../sqlite/database.ts"
import {
  type AuthKeys,
  hashSecret,
  isMasterKey,
  looksLikeIssuedKey,
  mintKey,
  randomSecret,
} from "./crypto.ts"
import type { BuiltInScope, ScopeSet } from "./scopes.ts"
import { uuidv7 } from "./uuidv7.ts"

/*
 * The auth tables as Drizzle reads and writes them. The SQL that creates them
 * ships in `migrations/auth/`, which an app copies into its own migrations;
 * the tests run on tables made from that SQL. Neither table holds a secret.
 * Instants are ISO 8601 text in UTC, written by the caller, so they compare
 * correctly as strings.
 */
const accessKeys = sqliteTable("access_keys", {
  /** UUIDv7. */
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** `<app>_` and the first characters of the key, for display. */
  prefix: text("prefix").notNull(),
  /** HMAC of the whole key, base64url. */
  hash: text("hash").notNull().unique(),
  scope: text("scope").notNull(),
  masterFingerprint: text("master_fingerprint").notNull(),
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at"),
  expiresAt: text("expires_at"),
  revokedAt: text("revoked_at"),
})

const sessions = sqliteTable(
  "sessions",
  {
    /**
     * UUIDv7: the handle the Access page ends a session by. The cookie's id
     * never leaves the browser, and neither does its hash.
     */
    id: text("id").primaryKey(),
    /** HMAC of the cookie's session id, base64url. */
    idHash: text("id_hash").notNull().unique(),
    /** The key that opened it, or null for the master key. Deleting the key ends it. */
    keyId: text("key_id").references(() => accessKeys.id, { onDelete: "cascade" }),
    masterFingerprint: text("master_fingerprint").notNull(),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: text("created_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (table) => [index("sessions_key_id").on(table.keyId)],
)

/** A session lasts this long after it was last used (standard: 90 days, extended on use). */
export const SESSION_LIFETIME_MS: number = 90 * 24 * 60 * 60 * 1000

/**
 * A session's expiry and a key's last-used time are written at most this
 * often, so reading pages does not mean a write per request.
 */
export const TOUCH_INTERVAL_MS: number = 60 * 1000

export const KEY_NAME_MAX_LENGTH = 64

/** Who a request is from. `S` is the app's own scopes. */
export interface Principal<S extends string = string> {
  /** The issued key, or null for the master key. */
  readonly keyId: string | null
  /** The key's name, or `master`. */
  readonly name: string
  /** The key's scope, or null for the master key, which is not limited by one. */
  readonly scope: BuiltInScope | S | null
  /** The session row, when the request came with a session cookie. */
  readonly sessionId: string | null
}

/** `disabled`: the key's scope is no longer one of the app's, so it authenticates nothing. */
export type KeyStatus = "active" | "expired" | "revoked" | "inactive" | "disabled"

export interface KeyRow {
  readonly id: string
  readonly name: string
  readonly prefix: string
  readonly scope: string
  readonly createdAt: string
  readonly lastUsedAt: string | null
  readonly expiresAt: string | null
  readonly revokedAt: string | null
  readonly status: KeyStatus
}

export interface SessionRow {
  readonly id: string
  /** The key's name, or `master`. */
  readonly name: string
  readonly keyId: string | null
  readonly userAgent: string
  readonly createdAt: string
  readonly lastSeenAt: string
  readonly expiresAt: string
}

export interface NewKey<S extends string = string> {
  readonly name: string
  readonly scope: BuiltInScope | S
  /** Null for a key that does not expire. */
  readonly expiresAt: Date | null
}

export type CreateKeyResult =
  | { readonly ok: true; readonly id: string; readonly key: string; readonly prefix: string }
  | { readonly ok: false; readonly problem: string }

export interface OpenedSession {
  /** The cookie's value. Never stored; only its HMAC is. */
  readonly secret: string
  readonly expiresAt: Date
  readonly principal: Principal
}

export interface FoundSession {
  readonly principal: Principal
  /** Set when this use extended the session, so the cookie is sent again with the new expiry. */
  readonly extendedTo: Date | null
}

export interface AuthStoreDependencies {
  readonly db: AppDatabase
  readonly keys: AuthKeys
  /** `<app>_`, from `keyPrefixOf`. */
  readonly keyPrefix: string
  /** The app's scopes, built-in and its own. */
  readonly scopes: ScopeSet
  readonly now: () => Date
}

/** Issued keys and sessions over the auth tables. */
export interface AuthStore {
  /** The current master key's fingerprint, which rows are active under. */
  readonly fingerprint: string
  createKey(input: NewKey): Promise<CreateKeyResult>
  listKeys(): Promise<KeyRow[]>
  revokeKey(id: string): Promise<boolean>
  /** The keys and sessions from an earlier master key, which `deleteInactive` deletes. */
  countInactive(): Promise<{ keys: number; sessions: number }>
  deleteInactive(): Promise<{ keys: number; sessions: number }>
  authenticateBearer(secret: string): Promise<Principal | null>
  openSession(secret: string, userAgent: string): Promise<OpenedSession | null>
  findSession(secret: string): Promise<FoundSession | null>
  closeSession(secret: string): Promise<void>
  endSession(id: string): Promise<boolean>
  listSessions(): Promise<SessionRow[]>
}

export function createAuthStore({
  db,
  keys,
  keyPrefix,
  scopes,
  now,
}: AuthStoreDependencies): AuthStore {
  const fingerprint = keys.fingerprint
  /** Scopes whose keys may sign in a browser. */
  const sessionScopes = scopes.names.filter(scopes.opensSession)
  const iso = (date: Date) => date.toISOString()

  /** The conditions under which a key row may be used now. */
  const activeKey = (at: string) =>
    and(
      eq(accessKeys.masterFingerprint, fingerprint),
      isNull(accessKeys.revokedAt),
      or(isNull(accessKeys.expiresAt), gt(accessKeys.expiresAt, at)),
    )

  function statusOf(row: typeof accessKeys.$inferSelect, at: string): KeyStatus {
    if (row.masterFingerprint !== fingerprint) return "inactive"
    if (row.revokedAt !== null) return "revoked"
    if (row.expiresAt !== null && row.expiresAt <= at) return "expired"
    if (!scopes.has(row.scope)) return "disabled"
    return "active"
  }

  async function createKey(input: NewKey): Promise<CreateKeyResult> {
    const name = input.name.trim()
    if (name.length === 0) return { ok: false, problem: "A key needs a name." }
    if (name.length > KEY_NAME_MAX_LENGTH) {
      return { ok: false, problem: `A key's name is at most ${KEY_NAME_MAX_LENGTH} characters.` }
    }
    if (!scopes.has(input.scope)) {
      return { ok: false, problem: `The scope must be one of ${scopes.names.join(", ")}.` }
    }
    if (input.expiresAt !== null && Number.isNaN(input.expiresAt.getTime())) {
      return { ok: false, problem: "The expiry must be a valid date." }
    }
    const at = now()
    if (input.expiresAt !== null && input.expiresAt.getTime() <= at.getTime()) {
      return { ok: false, problem: "The expiry must be in the future." }
    }
    const minted = mintKey(keyPrefix)
    const id = uuidv7(at.getTime())
    await db.insert(accessKeys).values({
      id,
      name,
      prefix: minted.prefix,
      hash: await hashSecret(keys.accessKeys, minted.key),
      scope: input.scope,
      masterFingerprint: fingerprint,
      createdAt: iso(at),
      expiresAt: input.expiresAt === null ? null : iso(input.expiresAt),
    })
    return { ok: true, id, key: minted.key, prefix: minted.prefix }
  }

  async function listKeys(): Promise<KeyRow[]> {
    const at = iso(now())
    const rows = await db.select().from(accessKeys).orderBy(desc(accessKeys.createdAt))
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scope: row.scope,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      status: statusOf(row, at),
    }))
  }

  /**
   * Revokes a key and ends every session it opened, in one batch. An expired
   * key can be revoked; a key from an earlier master key cannot, so its rows
   * stay exactly as they were in case the rotation is undone. False when
   * nothing was revoked.
   */
  async function revokeKey(id: string): Promise<boolean> {
    const current = and(eq(accessKeys.id, id), eq(accessKeys.masterFingerprint, fingerprint))
    const [revoked] = await db.batch([
      db
        .update(accessKeys)
        .set({ revokedAt: iso(now()) })
        .where(and(current, isNull(accessKeys.revokedAt)))
        .returning({ id: accessKeys.id }),
      db
        .delete(sessions)
        .where(
          and(
            eq(sessions.keyId, id),
            exists(db.select({ id: accessKeys.id }).from(accessKeys).where(current)),
          ),
        ),
    ])
    return revoked.length > 0
  }

  /**
   * How many keys and sessions were made under an earlier master key: what
   * `deleteInactive` would delete. `listSessions` shows none of those sessions.
   */
  async function countInactive(): Promise<{ keys: number; sessions: number }> {
    const count = sql<number>`count(*)`
    const [[keyCount], [sessionCount]] = await Promise.all([
      db.select({ count }).from(accessKeys).where(ne(accessKeys.masterFingerprint, fingerprint)),
      db.select({ count }).from(sessions).where(ne(sessions.masterFingerprint, fingerprint)),
    ])
    return { keys: Number(keyCount?.count ?? 0), sessions: Number(sessionCount?.count ?? 0) }
  }

  /** Deletes every key and session made under an earlier master key. */
  async function deleteInactive(): Promise<{ keys: number; sessions: number }> {
    const [endedSessions, deletedKeys] = await db.batch([
      db
        .delete(sessions)
        .where(ne(sessions.masterFingerprint, fingerprint))
        .returning({ id: sessions.id }),
      db
        .delete(accessKeys)
        .where(ne(accessKeys.masterFingerprint, fingerprint))
        .returning({ id: accessKeys.id }),
    ])
    return { keys: deletedKeys.length, sessions: endedSessions.length }
  }

  /** The principal for an issued key sent as `Authorization: Bearer`, or null. */
  async function authenticateBearer(secret: string): Promise<Principal | null> {
    if (!looksLikeIssuedKey(keyPrefix, secret)) return null
    const at = now()
    const [row] = await db
      .select()
      .from(accessKeys)
      .where(
        and(eq(accessKeys.hash, await hashSecret(keys.accessKeys, secret)), activeKey(iso(at))),
      )
    if (row === undefined || !scopes.has(row.scope)) return null
    // A key used within the interval is not written again: no statement at all, so a script
    // calling the API does not mean a write per request.
    if (row.lastUsedAt === null || at.getTime() - Date.parse(row.lastUsedAt) >= TOUCH_INTERVAL_MS) {
      await db
        .update(accessKeys)
        .set({ lastUsedAt: iso(at) })
        .where(and(eq(accessKeys.id, row.id), staleOrNull(accessKeys.lastUsedAt, at)))
    }
    return { keyId: row.id, name: row.name, scope: row.scope, sessionId: null }
  }

  /**
   * Signs in with the master key or an issued key whose scope can open a
   * session. Null when the key is not valid now.
   */
  async function openSession(secret: string, userAgent: string): Promise<OpenedSession | null> {
    const at = now()
    const expiresAt = new Date(at.getTime() + SESSION_LIFETIME_MS)
    const sessionSecret = randomSecret()
    const row = {
      id: uuidv7(at.getTime()),
      idHash: await hashSecret(keys.sessions, sessionSecret),
      masterFingerprint: fingerprint,
      userAgent: userAgent.slice(0, 512),
      createdAt: iso(at),
      lastSeenAt: iso(at),
      expiresAt: iso(expiresAt),
    }
    // Sessions that ran out are useless to everyone; they go when another opens.
    const expired = db.delete(sessions).where(lt(sessions.expiresAt, iso(at)))

    if (await isMasterKey(keys, secret)) {
      await db.batch([expired, db.insert(sessions).values({ ...row, keyId: null })])
      return {
        secret: sessionSecret,
        expiresAt,
        principal: { keyId: null, name: "master", scope: null, sessionId: row.id },
      }
    }
    if (!looksLikeIssuedKey(keyPrefix, secret)) return null

    const hash = await hashSecret(keys.accessKeys, secret)
    const usable = and(
      eq(accessKeys.hash, hash),
      activeKey(iso(at)),
      inArray(accessKeys.scope, sessionScopes),
    )
    const [, inserted] = await db.batch([
      expired,
      db
        .insert(sessions)
        .select(
          db
            .select({
              id: sql<string>`${row.id}`.as("id"),
              idHash: sql<string>`${row.idHash}`.as("id_hash"),
              keyId: accessKeys.id,
              masterFingerprint: sql<string>`${fingerprint}`.as("master_fingerprint"),
              userAgent: sql<string>`${row.userAgent}`.as("user_agent"),
              createdAt: sql<string>`${row.createdAt}`.as("created_at"),
              lastSeenAt: sql<string>`${row.lastSeenAt}`.as("last_seen_at"),
              expiresAt: sql<string>`${row.expiresAt}`.as("expires_at"),
            })
            .from(accessKeys)
            .where(usable),
        )
        .returning({ keyId: sessions.keyId }),
      db
        .update(accessKeys)
        .set({ lastUsedAt: iso(at) })
        .where(and(usable, staleOrNull(accessKeys.lastUsedAt, at))),
    ])
    const keyId = inserted[0]?.keyId
    if (keyId === undefined || keyId === null) return null
    const [key] = await db
      .select({ name: accessKeys.name, scope: accessKeys.scope })
      .from(accessKeys)
      .where(eq(accessKeys.id, keyId))
    if (key === undefined || !scopes.opensSession(key.scope)) return null
    return {
      secret: sessionSecret,
      expiresAt,
      principal: { keyId, name: key.name, scope: key.scope, sessionId: row.id },
    }
  }

  /**
   * The principal for a session cookie, or null when the session is unknown,
   * expired, from an earlier master key, or opened by a key that is no longer
   * active. A use extends the session, at most once per `TOUCH_INTERVAL_MS`.
   */
  async function findSession(secret: string): Promise<FoundSession | null> {
    const at = now()
    const idHash = await hashSecret(keys.sessions, secret)
    const [row] = await db
      .select({
        id: sessions.id,
        keyId: sessions.keyId,
        lastSeenAt: sessions.lastSeenAt,
        name: accessKeys.name,
        scope: accessKeys.scope,
      })
      .from(sessions)
      .leftJoin(accessKeys, eq(accessKeys.id, sessions.keyId))
      .where(
        and(
          eq(sessions.idHash, idHash),
          eq(sessions.masterFingerprint, fingerprint),
          gt(sessions.expiresAt, iso(at)),
          or(isNull(sessions.keyId), activeKey(iso(at))),
        ),
      )
    if (row === undefined) return null
    let principal: Principal
    if (row.keyId === null) {
      principal = { keyId: null, name: "master", scope: null, sessionId: row.id }
    } else if (row.scope !== null && row.name !== null && scopes.opensSession(row.scope)) {
      principal = { keyId: row.keyId, name: row.name, scope: row.scope, sessionId: row.id }
    } else {
      return null
    }

    if (at.getTime() - Date.parse(row.lastSeenAt) < TOUCH_INTERVAL_MS) {
      return { principal, extendedTo: null }
    }
    const extendedTo = new Date(at.getTime() + SESSION_LIFETIME_MS)
    const touches = [
      db
        .update(sessions)
        .set({ lastSeenAt: iso(at), expiresAt: iso(extendedTo) })
        .where(and(eq(sessions.id, row.id), staleOrNull(sessions.lastSeenAt, at)))
        .returning({ id: sessions.id }),
    ] as const
    const [touched] =
      row.keyId === null
        ? await db.batch(touches)
        : await db.batch([
            ...touches,
            db
              .update(accessKeys)
              .set({ lastUsedAt: iso(at) })
              .where(and(eq(accessKeys.id, row.keyId), staleOrNull(accessKeys.lastUsedAt, at))),
          ])
    return { principal, extendedTo: touched.length > 0 ? extendedTo : null }
  }

  /** Signing out: deletes the session the cookie names. */
  async function closeSession(secret: string): Promise<void> {
    const idHash = await hashSecret(keys.sessions, secret)
    await db.delete(sessions).where(eq(sessions.idHash, idHash))
  }

  /**
   * Ends one session from the Access page. False if there was no such session under the
   * current master key: sessions from an earlier key are kept, so a rotation can be undone.
   */
  async function endSession(id: string): Promise<boolean> {
    const ended = await db
      .delete(sessions)
      .where(and(eq(sessions.id, id), eq(sessions.masterFingerprint, fingerprint)))
      .returning({ id: sessions.id })
    return ended.length > 0
  }

  /** The sessions that can still be used, newest first. */
  async function listSessions(): Promise<SessionRow[]> {
    const at = iso(now())
    const rows = await db
      .select({
        id: sessions.id,
        keyId: sessions.keyId,
        name: accessKeys.name,
        userAgent: sessions.userAgent,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .leftJoin(accessKeys, eq(accessKeys.id, sessions.keyId))
      .where(
        and(
          eq(sessions.masterFingerprint, fingerprint),
          gt(sessions.expiresAt, at),
          or(isNull(sessions.keyId), activeKey(at)),
        ),
      )
      .orderBy(desc(sessions.lastSeenAt))
    return rows.map((row) => ({ ...row, name: row.name ?? "master" }))
  }

  return {
    fingerprint,
    createKey,
    listKeys,
    revokeKey,
    countInactive,
    deleteInactive,
    authenticateBearer,
    openSession,
    findSession,
    closeSession,
    endSession,
    listSessions,
  }
}

/** A timestamp column last written at least `TOUCH_INTERVAL_MS` before `at`, or never. */
function staleOrNull(column: typeof sessions.lastSeenAt | typeof accessKeys.lastUsedAt, at: Date) {
  const threshold = new Date(at.getTime() - TOUCH_INTERVAL_MS).toISOString()
  return or(isNull(column), lte(column, threshold))
}
