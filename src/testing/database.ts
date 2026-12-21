import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DatabaseLimits } from "node:sqlite"

import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"

import { D1_LIMITS } from "../sqlite/limits.ts"
import type { NodeDatabase } from "../sqlite/node/database.ts"
import type { Migration } from "../sqlite/node/migrations.ts"
import { describeRefusal, openDatabase } from "../sqlite/node/open.ts"

export interface TemporaryDatabase<R extends AnyRelations = EmptyRelations> {
  readonly path: string
  readonly db: NodeDatabase<R>
  /** A second, independent connection to the same file, as another process would have. */
  connect(): NodeDatabase<R>
  /** Closes every connection and removes the directory. */
  dispose(): void
}

/**
 * A throwaway database for a test: a fresh file in a temporary directory,
 * opened through `openDatabase` with `migrations` applied, and removed again
 * on disposal. Its connections have D1's limits, so a test on Node fails on a
 * statement that is too large for D1; `limits: {}` leaves SQLite's own.
 */
export function temporaryDatabase<R extends AnyRelations = EmptyRelations>(
  migrations: readonly Migration[] = [],
  config: { relations?: R; limits?: Partial<DatabaseLimits> } = {},
): TemporaryDatabase<R> {
  const directory = mkdtempSync(join(tmpdir(), "app-kit-"))
  const path = join(directory, "app.sqlite")
  const handles: NodeDatabase<R>[] = []
  const open = (): NodeDatabase<R> => {
    const opened = openDatabase<R>(path, {
      create: true,
      migrations,
      ...config,
      limits: config.limits ?? D1_LIMITS,
    })
    if (!opened.ok) throw new Error(describeRefusal(opened.refusal))
    handles.push(opened.value.db)
    return opened.value.db
  }
  return {
    path,
    db: open(),
    connect: open,
    dispose() {
      for (const handle of handles.splice(0)) handle.close()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}
