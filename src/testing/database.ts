import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"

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
 * on disposal.
 */
export function temporaryDatabase<R extends AnyRelations = EmptyRelations>(
  migrations: readonly Migration[] = [],
  config: { relations?: R } = {},
): TemporaryDatabase<R> {
  const directory = mkdtempSync(join(tmpdir(), "app-kit-"))
  const path = join(directory, "app.sqlite")
  const handles: NodeDatabase<R>[] = []
  const open = (): NodeDatabase<R> => {
    const opened = openDatabase<R>(path, { create: true, migrations, ...config })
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
