import { MAX_STATEMENT_BYTES } from "./rules.ts"

/** D1's limit on bound parameters per statement. `node:sqlite` allows far more. */
export const MAX_BOUND_PARAMETERS = 100

/**
 * D1's limits as `node:sqlite` names them: bound parameters in a statement, a
 * statement's bytes, and the bytes of one string, blob or row. A Node
 * connection given these refuses a statement D1 would refuse for its size.
 */
export const D1_LIMITS: {
  readonly variableNumber: number
  readonly sqlLength: number
  readonly length: number
} = {
  variableNumber: MAX_BOUND_PARAMETERS,
  sqlLength: MAX_STATEMENT_BYTES,
  length: 2_000_000,
}

/**
 * `rows` in chunks small enough that a multi-row insert stays within D1's
 * bound-parameter limit. Drizzle binds a parameter for every column a row has
 * a value for and every column with a `.default()` or `$defaultFn`, so
 * `parametersPerRow` counts those, not the keys of the row objects; the
 * table's column count is always safe. `reserved` is the statement's other
 * parameters, such as those of an `onConflictDoUpdate` set.
 */
export function chunkRows<T>(rows: readonly T[], parametersPerRow: number, reserved = 0): T[][] {
  if (!Number.isInteger(parametersPerRow) || parametersPerRow < 1) {
    throw new RangeError(
      `chunkRows: parametersPerRow must be a positive integer, not ${parametersPerRow}`,
    )
  }
  if (!Number.isInteger(reserved) || reserved < 0) {
    throw new RangeError(`chunkRows: reserved must be a non-negative integer, not ${reserved}`)
  }
  const size = Math.floor((MAX_BOUND_PARAMETERS - reserved) / parametersPerRow)
  if (size < 1) {
    throw new RangeError(
      `chunkRows: a row of ${parametersPerRow} parameters and ${reserved} reserved is over the ${MAX_BOUND_PARAMETERS}-parameter limit`,
    )
  }
  const chunks: T[][] = []
  for (let start = 0; start < rows.length; start += size) {
    chunks.push(rows.slice(start, start + size))
  }
  return chunks
}
