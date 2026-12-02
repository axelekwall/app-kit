import type { BatchItem, BatchResponse } from "drizzle-orm/batch"
import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"

/**
 * The database shared code holds, on D1 and on `node:sqlite` alike: async
 * operations, `batch` for atomic writes, and no `transaction`, which D1 refuses.
 *
 * A write that depends on a read goes in one batch with a guard: `nextRevision`
 * to abort the batch, or `INSERT … SELECT … WHERE changes() = 1` to skip one
 * statement.
 */
export type AppDatabase<R extends AnyRelations = EmptyRelations> = Omit<
  SQLiteAsyncDatabase<"async", unknown, R>,
  "transaction"
> & {
  batch<U extends BatchItem<"sqlite">, T extends Readonly<[U, ...U[]]>>(
    items: T,
  ): Promise<BatchResponse<T>>
}
