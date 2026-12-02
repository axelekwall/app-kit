export type ConstraintKind = "unique" | "primary-key" | "foreign-key" | "check" | "not-null"

/** A constraint failure, the same on D1 and on `node:sqlite`. */
export class ConstraintViolation extends Error {
  override readonly name = "ConstraintViolation"
  readonly kind: ConstraintKind
  /**
   * What SQLite named: `table.column`, several joined by ", ", `index 'name'`,
   * or the CHECK expression. Empty for a foreign key, where SQLite names
   * nothing.
   */
  readonly target: string

  constructor(kind: ConstraintKind, target: string, options?: ErrorOptions) {
    super(target ? `${kind} constraint failed: ${target}` : `${kind} constraint failed`, options)
    this.kind = kind
    this.target = target
  }
}

/** `node:sqlite`'s extended result codes for the five kinds. */
const ERRCODES: ReadonlyMap<number, ConstraintKind> = new Map([
  [2067, "unique"],
  [1555, "primary-key"],
  [787, "foreign-key"],
  [275, "check"],
  [1299, "not-null"],
])

/** The extended code names D1 puts in its message text. */
const EXTENDED: ReadonlyMap<string, ConstraintKind> = new Map([
  ["UNIQUE", "unique"],
  ["PRIMARYKEY", "primary-key"],
  ["FOREIGNKEY", "foreign-key"],
  ["CHECK", "check"],
  ["NOTNULL", "not-null"],
])

/**
 * D1's text: `UNIQUE constraint failed: p.slug: SQLITE_CONSTRAINT (extended:
 * SQLITE_CONSTRAINT_UNIQUE)`, after a prefix that differs by path (`D1_ERROR: `
 * from the binding, `[7500] ` from the HTTP API, or the reset notice for a
 * deferred violation), so it is searched for anywhere in the message.
 */
const D1_MESSAGE =
  /(?:UNIQUE|FOREIGN KEY|CHECK|NOT NULL) constraint failed(?:: (?!SQLITE_CONSTRAINT \()(.*?))?: SQLITE_CONSTRAINT \(extended: SQLITE_CONSTRAINT_([A-Z]+)\)/s

/** `node:sqlite`'s text: `UNIQUE constraint failed: p.slug`. */
const NODE_MESSAGE = /constraint failed(?:: (.*))?$/s

/** How far down a cause chain to look: Drizzle adds one level, D1 one more. */
const MAX_DEPTH = 8

/**
 * The constraint violation behind an error from either driver, or null for any
 * other error. Drizzle wraps a failing statement in an error whose message
 * quotes the query and its parameters, and throws a batch's error unwrapped;
 * D1 puts its own error as the cause of the one it throws. Only the innermost
 * error of the cause chain is read, so text in a wrapper's message, such as a
 * quoted parameter, cannot pass for a violation.
 */
export function constraintViolationOf(problem: unknown): ConstraintViolation | null {
  if (problem instanceof ConstraintViolation) return problem
  if (!(problem instanceof Error)) return null
  let innermost = problem
  for (let depth = 0; innermost.cause instanceof Error && depth < MAX_DEPTH; depth++) {
    innermost = innermost.cause
  }
  return innermost instanceof ConstraintViolation ? innermost : fromError(innermost)
}

function fromError(error: Error): ConstraintViolation | null {
  const errcode = (error as { errcode?: unknown }).errcode
  if (typeof errcode === "number") {
    const kind = ERRCODES.get(errcode)
    if (!kind) return null
    return new ConstraintViolation(kind, NODE_MESSAGE.exec(error.message)?.[1] ?? "", {
      cause: error,
    })
  }
  const match = D1_MESSAGE.exec(error.message)
  const kind = match && EXTENDED.get(match[2] ?? "")
  if (!kind) return null
  return new ConstraintViolation(kind, match[1] ?? "", { cause: error })
}
