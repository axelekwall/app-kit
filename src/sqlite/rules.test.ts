import { describe, expect, test } from "vite-plus/test"

import { checkHistory, checkLayout, checkStatements, splitStatements } from "./rules.ts"

const migration = (name: string, sql: string) => ({ name: `${name}/migration.sql`, sql })

describe("splitStatements", () => {
  test("splits at semicolons outside strings, identifiers and comments", () => {
    const statements = splitStatements(`
      CREATE TABLE "a;b" (x text DEFAULT ';'); -- a comment; with a semicolon
      /* another; */ INSERT INTO [c;d] VALUES ('it''s;');
      --> statement-breakpoint
      ;
    `)
    expect(statements.map((statement) => statement.tokens[0]?.text)).toEqual(["CREATE", "INSERT"])
  })

  test("keeps a trigger's body, CASE included, in its CREATE TRIGGER", () => {
    const statements = splitStatements(`
      CREATE TEMP TRIGGER t AFTER INSERT ON a BEGIN
        UPDATE a SET x = CASE WHEN new.x IS NULL THEN 'none' ELSE new.x END, end = 1;
        DELETE FROM b;
      END;
      CREATE TABLE trigger_log (begin text, "end" text);
    `)
    expect(statements).toHaveLength(2)
    expect(statements[0]?.text).toMatch(/END$/)
    expect(statements[1]?.text).toMatch(/^CREATE TABLE trigger_log/)
  })
})

describe("checkLayout", () => {
  test("accepts Drizzle Kit 1.0's folders and ignores dotfiles", () => {
    expect(
      checkLayout([
        { name: "20261201154432_init", files: ["migration.sql", "snapshot.json"] },
        { name: "20261202000000_more", files: ["migration.sql"] },
        { name: ".DS_Store", files: null },
      ]),
    ).toEqual([])
  })

  test("refuses a file in the folder, a folder without migration.sql, and a name without a timestamp", () => {
    const problems = checkLayout([
      { name: "0001_flat.sql", files: null },
      { name: "20261201154432_empty", files: ["snapshot.json"] },
      { name: "0002_numbered", files: ["migration.sql"] },
    ])
    expect(problems.map((problem) => [problem.rule, problem.migration])).toEqual([
      ["layout", "0001_flat.sql"],
      ["layout", "0002_numbered"],
      ["layout", "20261201154432_empty"],
    ])
  })

  test("refuses two folders with the same prefix", () => {
    const problems = checkLayout([
      { name: "20261201154432_init", files: ["migration.sql"] },
      { name: "20261201154432_add_x", files: ["migration.sql"] },
    ])
    expect(problems).toEqual([
      expect.objectContaining({ rule: "duplicate-prefix", migration: "20261201154432_add_x" }),
    ])
  })
})

describe("checkStatements", () => {
  const rules = (sql: string) =>
    checkStatements(migration("1_x", sql)).map((problem) => problem.rule)

  test("refuses PRAGMA foreign_keys in any form, and nothing in comments or strings", () => {
    expect(rules("PRAGMA foreign_keys=OFF;")).toEqual(["foreign-keys-pragma"])
    expect(rules('pragma main."foreign_keys" = 0;')).toEqual(["foreign-keys-pragma"])
    expect(rules("PRAGMA foreign_keys;")).toEqual(["foreign-keys-pragma"])
    expect(rules("PRAGMA 'foreign_keys'=OFF; PRAGMA main.'foreign_keys' = 0;")).toEqual([
      "foreign-keys-pragma",
      "foreign-keys-pragma",
    ])
    expect(rules("PRAGMA defer_foreign_keys = on; PRAGMA defer_foreign_keys = off;")).toEqual([])
    expect(rules("PRAGMA foreign_key_list(foreign_keys);")).toEqual([])
    expect(
      rules("-- PRAGMA foreign_keys=OFF;\nINSERT INTO t VALUES ('PRAGMA foreign_keys=OFF');"),
    ).toEqual([])
  })

  test("refuses transaction statements, and allows a trigger's BEGIN … END", () => {
    expect(rules("BEGIN TRANSACTION; CREATE TABLE t (x); COMMIT;")).toEqual([
      "transaction-statement",
      "transaction-statement",
    ])
    expect(rules("SAVEPOINT s; RELEASE s; ROLLBACK; END;")).toHaveLength(4)
    expect(rules("CREATE TRIGGER t AFTER INSERT ON a BEGIN DELETE FROM b; END;")).toEqual([])
  })

  test("refuses a statement over 100 KB", () => {
    const values = Array.from({ length: 20_000 }, (_, index) => `(${index})`).join(", ")
    expect(rules(`INSERT INTO t VALUES ${values};`)).toEqual(["statement-size"])
  })
})

describe("checkHistory", () => {
  const init = migration("20261201000000_init", "CREATE TABLE a (x);")
  const more = migration("20261202000000_more", "CREATE TABLE b (x);")

  test("accepts new migrations after the newest on the base", () => {
    expect(checkHistory([init], [init, more])).toEqual([])
  })

  test("refuses a changed or removed base migration", () => {
    expect(checkHistory([init, more], [{ ...init, sql: "CREATE TABLE a (y);" }])).toEqual([
      expect.objectContaining({
        rule: "history",
        migration: init.name,
        message: expect.stringContaining("changed"),
      }),
      expect.objectContaining({
        rule: "history",
        migration: more.name,
        message: expect.stringContaining("removed"),
      }),
    ])
  })

  test("refuses a new migration that sorts before the newest on the base", () => {
    const early = migration("20261201120000_early", "CREATE TABLE c (x);")
    expect(checkHistory([init, more], [init, early, more])).toEqual([
      expect.objectContaining({
        migration: early.name,
        message: expect.stringContaining("sorts before"),
      }),
    ])
  })

  test("with squash, allows exactly one baseline in place of the base", () => {
    const baseline = migration("20261203000000_baseline", "CREATE TABLE a (x); CREATE TABLE b (x);")
    expect(checkHistory([init, more], [baseline], { squash: true })).toEqual([])
    expect(checkHistory([init, more], [init, baseline], { squash: true })).toHaveLength(1)
    expect(
      checkHistory([init, more], [baseline, { ...baseline, name: "x" }], { squash: true }),
    ).toHaveLength(1)
  })
})
