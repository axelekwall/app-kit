import { DatabaseSync } from "node:sqlite"

import { DrizzleQueryError } from "drizzle-orm/errors"
import { describe, expect, test } from "vite-plus/test"

import { ConstraintViolation, constraintViolationOf } from "./constraint.ts"

/** The error `node:sqlite` throws for `statement`, after the schema below. */
function nodeError(statement: string): unknown {
  const file = new DatabaseSync(":memory:")
  file.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE p (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE);
    CREATE TABLE c (
      id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL REFERENCES p (id),
      qty INTEGER NOT NULL CHECK (qty >= 0)
    );
    CREATE UNIQUE INDEX c_qty_expr_unique ON c (qty * 2);
    INSERT INTO p VALUES ('p1', 'one');
    INSERT INTO c VALUES ('c1', 'p1', 1);
  `)
  try {
    file.exec(statement)
  } catch (error) {
    return error
  } finally {
    file.close()
  }
  throw new Error(`no error from ${statement}`)
}

describe("constraintViolationOf on node:sqlite", () => {
  test.each([
    ["unique", "INSERT INTO p VALUES ('p2', 'one')", "p.slug"],
    ["primary-key", "INSERT INTO p VALUES ('p1', 'two')", "p.id"],
    ["foreign-key", "INSERT INTO c VALUES ('c2', 'nope', 3)", ""],
    ["check", "INSERT INTO c VALUES ('c2', 'p1', -1)", "qty >= 0"],
    ["not-null", "INSERT INTO c VALUES ('c2', 'p1', NULL)", "c.qty"],
    ["unique", "INSERT INTO c VALUES ('c2', 'p1', 1)", "index 'c_qty_expr_unique'"],
  ])("%s from %s", (kind, statement, target) => {
    const error = nodeError(statement)
    const violation = constraintViolationOf(error)
    expect(violation).toBeInstanceOf(ConstraintViolation)
    expect({ kind: violation?.kind, target: violation?.target }).toEqual({ kind, target })
    expect(violation?.cause).toBe(error)
  })

  test("inside Drizzle's wrapper", () => {
    const error = nodeError("INSERT INTO p VALUES ('p2', 'one')") as Error
    const wrapped = new DrizzleQueryError("insert into p …", ["p2", "one"], error)
    expect(constraintViolationOf(wrapped)?.kind).toBe("unique")
  })

  test("not for other errors", () => {
    expect(constraintViolationOf(nodeError("SELECT * FROM missing"))).toBeNull()
  })
})

/**
 * D1 messages as recorded from workerd and from the D1 HTTP API. The workerd
 * suite holds the binding's text; these hold the parsing.
 */
const D1 = {
  unique:
    "UNIQUE constraint failed: p.slug: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)",
  "primary-key":
    "UNIQUE constraint failed: p.id: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_PRIMARYKEY)",
  "foreign-key":
    "FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)",
  check: "CHECK constraint failed: qty >= 0: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_CHECK)",
  "not-null":
    "NOT NULL constraint failed: c.qty: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_NOTNULL)",
} as const

/** The shape D1's binding throws: the prefixed text, with the bare text as its cause. */
function bindingError(text: string): Error {
  return new Error(`D1_ERROR: ${text}`, { cause: new Error(text) })
}

describe("constraintViolationOf on D1", () => {
  test.each([
    ["unique", "p.slug"],
    ["primary-key", "p.id"],
    ["foreign-key", ""],
    ["check", "qty >= 0"],
    ["not-null", "c.qty"],
  ] as const)("%s from the binding", (kind, target) => {
    const violation = constraintViolationOf(bindingError(D1[kind]))
    expect({ kind: violation?.kind, target: violation?.target }).toEqual({ kind, target })
  })

  test("from the HTTP API, with its code in front", () => {
    const violation = constraintViolationOf(new Error(`[7500] ${D1.unique}`))
    expect({ kind: violation?.kind, target: violation?.target }).toEqual({
      kind: "unique",
      target: "p.slug",
    })
  })

  test("from the reset notice of a deferred violation", () => {
    const message =
      "D1 DB was reset and rolled back to its last known good state because the application " +
      `left the database in a state where constraints were violated: ${D1["foreign-key"]}`
    expect(constraintViolationOf(new Error(message))?.kind).toBe("foreign-key")
  })

  test("an expression index", () => {
    const text =
      "UNIQUE constraint failed: index 'c_qty_expr_unique': SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_UNIQUE)"
    expect(constraintViolationOf(bindingError(text))?.target).toBe("index 'c_qty_expr_unique'")
  })

  test("inside Drizzle's wrapper", () => {
    const wrapped = new DrizzleQueryError("insert into p …", [], bindingError(D1.check))
    expect(constraintViolationOf(wrapped)?.kind).toBe("check")
  })

  test("not for another extended code", () => {
    const text = "constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)"
    expect(constraintViolationOf(bindingError(text))).toBeNull()
  })

  test("not for a limit error", () => {
    const text = "too many SQL variables at offset 409: SQLITE_ERROR"
    expect(constraintViolationOf(bindingError(text))).toBeNull()
  })
})

describe("constraintViolationOf", () => {
  test("reads only the innermost error, not text a wrapper quotes", () => {
    const driver = nodeError("SELECT * FROM missing") as Error
    const wrapped = new DrizzleQueryError("insert into p …", [D1.unique], driver)
    expect(wrapped.message).toContain("SQLITE_CONSTRAINT_UNIQUE")
    expect(constraintViolationOf(wrapped)).toBeNull()
  })

  test("is null for what is not an error", () => {
    expect(constraintViolationOf("UNIQUE constraint failed")).toBeNull()
    expect(constraintViolationOf(undefined)).toBeNull()
  })

  test("finds a violation at the end of a cause chain", () => {
    const violation = new ConstraintViolation("check", "qty >= 0")
    expect(constraintViolationOf(new Error("saving", { cause: violation }))).toBe(violation)
  })

  test("returns a violation it is given", () => {
    const violation = new ConstraintViolation("unique", "p.slug")
    expect(constraintViolationOf(violation)).toBe(violation)
    expect(violation.message).toBe("unique constraint failed: p.slug")
  })
})
