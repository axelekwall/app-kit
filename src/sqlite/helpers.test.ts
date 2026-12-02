import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expect, test } from "vite-plus/test"

import { ConstraintViolation } from "./constraint.ts"
import { changedRows, isStaleRevision } from "./guards.ts"
import { chunkRows, MAX_BOUND_PARAMETERS } from "./limits.ts"
import { compareMigrationNames } from "./migrations.ts"

const lists = sqliteTable("lists", {
  id: text().primaryKey(),
  revision: integer().notNull(),
  name: text().notNull(),
})

describe("isStaleRevision", () => {
  test("is the not-null failure on the revision column", () => {
    expect(
      isStaleRevision(new ConstraintViolation("not-null", "lists.revision"), lists.revision),
    ).toBe(true)
  })

  test("not on another column or kind", () => {
    expect(isStaleRevision(new ConstraintViolation("not-null", "lists.name"), lists.revision)).toBe(
      false,
    )
    expect(
      isStaleRevision(new ConstraintViolation("check", "lists.revision"), lists.revision),
    ).toBe(false)
  })
})

describe("changedRows", () => {
  test("reads D1's and the Node adapter's results", () => {
    expect(changedRows({ success: true, meta: { changes: 2 } })).toBe(2)
    expect(changedRows({ changes: 1, lastInsertRowid: 4 })).toBe(1)
    expect(changedRows({ changes: 3n })).toBe(3)
  })

  test("refuses anything else", () => {
    expect(() => changedRows([])).toThrow(TypeError)
    expect(() => changedRows(undefined)).toThrow(TypeError)
  })
})

describe("chunkRows", () => {
  test("keeps each chunk within the parameter limit", () => {
    const rows = Array.from({ length: 70 }, (_, index) => index)
    const chunks = chunkRows(rows, 3)
    expect(chunks.map((chunk) => chunk.length)).toEqual([33, 33, 4])
    expect(chunks.flat()).toEqual(rows)
    expect(Math.max(...chunks.map((chunk) => chunk.length * 3))).toBeLessThanOrEqual(
      MAX_BOUND_PARAMETERS,
    )
  })

  test("returns no chunks for no rows", () => {
    expect(chunkRows([], 4)).toEqual([])
  })

  test("leaves room for the statement's other parameters", () => {
    const chunks = chunkRows(
      Array.from({ length: 50 }, (_, index) => index),
      3,
      10,
    )
    expect(chunks.map((chunk) => chunk.length)).toEqual([30, 20])
  })

  test("refuses a row that cannot fit", () => {
    expect(() => chunkRows([1], 0)).toThrow(RangeError)
    expect(() => chunkRows([1], 101)).toThrow(RangeError)
    expect(() => chunkRows([1], 50, 51)).toThrow(RangeError)
  })
})

describe("compareMigrationNames", () => {
  test("orders by the leading number, then by name", () => {
    const names = [
      "20261202090000_b/migration.sql",
      "20261201154432_relax/migration.sql",
      "20261201154432_init/migration.sql",
    ]
    expect(names.toSorted(compareMigrationNames)).toEqual([
      "20261201154432_init/migration.sql",
      "20261201154432_relax/migration.sql",
      "20261202090000_b/migration.sql",
    ])
  })

  test("compares numbers as numbers and puts unnumbered names last", () => {
    expect(
      ["10_c.sql", "9_b.sql", "1_a.sql", "readme.sql"].toSorted(compareMigrationNames),
    ).toEqual(["1_a.sql", "9_b.sql", "10_c.sql", "readme.sql"])
  })
})
