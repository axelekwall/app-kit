import type { DatabaseLimits, DatabaseSync, SQLInputValue } from "node:sqlite"

import type { Logger } from "drizzle-orm"
import { nodeSQLiteCodecs } from "drizzle-orm/node-sqlite/codecs"
import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"
import { drizzle, type SqliteProxyBatchItem } from "drizzle-orm/sqlite-proxy"

import type { AppDatabase } from "../database.ts"
import { tokenize, withoutCte } from "../sql.ts"

/** What `run()` returns on Node. `changedRows` reads `changes`. */
export interface NodeRunResult {
  readonly changes: number
  readonly lastInsertRowid: number
}

/** A Node database: the contract, and a way to close its file. */
export type NodeDatabase<R extends AnyRelations = EmptyRelations> = AppDatabase<R> & {
  close(): void
}

type Query =
  | SqliteProxyBatchItem
  | { sql: string; params: unknown[]; method: "get" | "all"; rowMode?: "array" | "object" }

/**
 * The contract over an open `node:sqlite` file: Drizzle's proxy driver with the
 * node-sqlite codecs and integers read as bigints, so values decode as they do
 * on D1, and each batch in one transaction: BEGIN IMMEDIATE, or BEGIN DEFERRED
 * when every statement only reads, so a read does not wait for a writer.
 * Drizzle's own node-sqlite driver runs synchronously and has no batch, so it
 * cannot carry the contract.
 *
 * `limits` are set on `file`: `D1_LIMITS` makes it refuse what D1 would refuse
 * for its size. Without them the connection keeps the limits it has.
 */
export function nodeDatabase<R extends AnyRelations = EmptyRelations>(
  file: DatabaseSync,
  config: { relations?: R; logger?: Logger; limits?: Partial<DatabaseLimits> } = {},
): NodeDatabase<R> {
  Object.assign(file.limits, config.limits)
  const execute = (query: Query): unknown => {
    const statement = file.prepare(query.sql)
    statement.setReadBigInts(true)
    const params = query.params as SQLInputValue[]
    if (query.method === "run") {
      const result = statement.run(...params)
      return {
        changes: Number(result.changes),
        lastInsertRowid: Number(result.lastInsertRowid),
      } satisfies NodeRunResult
    }
    statement.setReturnArrays(query.rowMode !== "object")
    if (query.method === "get") {
      const row = statement.get(...params)
      return row === undefined ? undefined : numbers(row)
    }
    return statement.all(...params).map(numbers)
  }

  const db = drizzle<R, NodeRunResult>(
    {
      get: async (sql: string, params: unknown[], rowMode?: "array" | "object") =>
        execute({ sql, params, method: "get", rowMode: rowMode ?? "array" }) as never,
      all: async (sql: string, params: unknown[], rowMode?: "array" | "object") =>
        execute({ sql, params, method: "all", rowMode: rowMode ?? "array" }) as never,
      run: async (sql, params) => execute({ sql, params, method: "run" }) as NodeRunResult,
      // Synchronous inside, so nothing else on this connection runs between BEGIN and COMMIT.
      batch: async (queries) => {
        file.exec(queries.every(({ sql }) => onlyReads(sql)) ? "BEGIN DEFERRED" : "BEGIN IMMEDIATE")
        try {
          const results = queries.map(execute)
          file.exec("COMMIT")
          return results
        } catch (error) {
          if (file.isTransaction) file.exec("ROLLBACK")
          throw error
        }
      },
    },
    {
      codecs: nodeSQLiteCodecs,
      ...(config.relations ? { relations: config.relations } : {}),
      ...(config.logger ? { logger: config.logger } : {}),
    },
  )
  return Object.assign(db, { close: () => file.close() })
}

/**
 * Whether a statement is a SELECT, with or without a WITH clause. Anything
 * else, a PRAGMA or a statement that starts with a comment included, counts as
 * a write, which costs the batch the write lock and nothing more.
 */
function onlyReads(sql: string): boolean {
  if (/^\s*SELECT\b/i.test(sql)) return true
  if (!/^\s*WITH\b/i.test(sql)) return false
  return withoutCte(tokenize(sql))[0]?.text.toUpperCase() === "SELECT"
}

/**
 * A row with its bigints as numbers. Integers are read as bigints so that one
 * above 2^53 does not throw, then turned into numbers as D1 returns them: the
 * codecs convert typed columns, but a raw `sql` field has no codec.
 */
function numbers<T>(row: T): T {
  if (Array.isArray(row)) {
    return row.map((value: unknown) => (typeof value === "bigint" ? Number(value) : value)) as T
  }
  const object = row as Record<string, unknown>
  for (const key in object) {
    if (typeof object[key] === "bigint") object[key] = Number(object[key])
  }
  return row
}
