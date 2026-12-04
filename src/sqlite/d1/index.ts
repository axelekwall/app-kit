/**
 * The contract on D1, for a Worker. Imports no Node modules.
 */

import type { Logger } from "drizzle-orm"
import { drizzle, type AnyD1Database } from "drizzle-orm/d1"
import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"

import type { AppDatabase } from "../database.ts"

/**
 * Drizzle's D1 driver, typed as the contract. Errors are not translated:
 * `constraintViolationOf` recognises D1's where they are caught.
 */
export function d1Database<R extends AnyRelations = EmptyRelations>(
  binding: AnyD1Database,
  config: { relations?: R; logger?: Logger } = {},
): AppDatabase<R> {
  return drizzle<R>(binding, {
    ...(config.relations ? { relations: config.relations } : {}),
    ...(config.logger ? { logger: config.logger } : {}),
  })
}
