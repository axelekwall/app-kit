import { DatabaseSync } from "node:sqlite"

import { afterEach, describe, expect, test } from "vite-plus/test"

import { adoptBaseline, BaselineError, baselineDifference } from "./adopt.ts"
import type { Migration } from "./migrations.ts"

/**
 * A baseline as Drizzle Kit 1.0.0-rc.6 writes one: `.unique()` inline, named
 * foreign keys, no NOT NULL on a text primary key, CHECKs without the table.
 */
const BASELINE: Migration = {
  name: "20261201000000_baseline/migration.sql",
  sql: `CREATE TABLE \`list\` (
	\`id\` text PRIMARY KEY,
	\`name\` text NOT NULL UNIQUE COLLATE NOCASE,
	\`kind\` text DEFAULT 'plain' NOT NULL,
	\`done\` integer DEFAULT false NOT NULL,
	\`revision\` integer DEFAULT 1 NOT NULL,
	CONSTRAINT "list_revision_positive" CHECK("revision" > 0)
);
--> statement-breakpoint
CREATE TABLE \`item\` (
	\`id\` text PRIMARY KEY,
	\`list_id\` text NOT NULL,
	\`quantity\` integer NOT NULL,
	CONSTRAINT \`fk_item_list_id_list_id_fk\` FOREIGN KEY (\`list_id\`) REFERENCES \`list\`(\`id\`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX \`item_list\` ON \`item\` (\`list_id\`) WHERE "quantity" > 0;--> statement-breakpoint
CREATE TRIGGER \`list_touch\` AFTER UPDATE ON \`list\` BEGIN UPDATE \`list\` SET \`kind\` = 'touched' WHERE \`id\` = NEW.\`id\` AND 0; END;`,
}

/**
 * The same schema reached the way an old history reaches it, as Kit 0.31
 * wrote it: columns added later, a rebuild through `__new_list`, NOT NULL on
 * the primary key, an unnamed foreign key, `.unique()` as a unique index, and
 * CHECKs and partial indexes qualified with their table.
 */
const HISTORY = `
CREATE TABLE \`__drizzle_migrations\` (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);
CREATE TABLE \`list\` (\`id\` text PRIMARY KEY NOT NULL, \`name\` text NOT NULL COLLATE NOCASE);
CREATE UNIQUE INDEX \`list_name_unique\` ON \`list\` (\`name\`);
CREATE TABLE \`item\` (\`id\` text PRIMARY KEY NOT NULL, \`list_id\` text NOT NULL, \`quantity\` integer NOT NULL, FOREIGN KEY (\`list_id\`) REFERENCES \`list\`(\`id\`) ON UPDATE no action ON DELETE cascade);
ALTER TABLE \`list\` ADD \`revision\` integer DEFAULT 1 NOT NULL;
CREATE TABLE \`__new_list\` (\`id\` text PRIMARY KEY NOT NULL, \`name\` text NOT NULL COLLATE NOCASE, \`revision\` integer DEFAULT 1 NOT NULL, CONSTRAINT "list_revision_positive" CHECK("__new_list"."revision" > 0));
INSERT INTO \`__new_list\` SELECT \`id\`, \`name\`, \`revision\` FROM \`list\`;
DROP TABLE \`list\`;
ALTER TABLE \`__new_list\` RENAME TO \`list\`;
CREATE UNIQUE INDEX \`list_name_unique\` ON \`list\` (\`name\`);
ALTER TABLE \`list\` ADD \`kind\` text DEFAULT 'plain' NOT NULL;
ALTER TABLE \`list\` ADD \`done\` integer DEFAULT false NOT NULL;
CREATE INDEX \`item_list\` ON \`item\` (\`list_id\`) WHERE "item"."quantity" > 0;
CREATE TRIGGER \`list_touch\` AFTER UPDATE ON \`list\` BEGIN UPDATE \`list\` SET \`kind\` = 'touched' WHERE \`id\` = NEW.\`id\` AND 0; END;
`

const files: DatabaseSync[] = []
afterEach(() => {
  for (const file of files.splice(0)) file.close()
})

function fileWith(statements: string): DatabaseSync {
  const file = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false })
  file.exec(statements)
  files.push(file)
  return file
}

/** Whether two schemas, each built from its own SQL, compare equal. */
function same(a: string, b: string): boolean {
  return baselineDifference(fileWith(a), { name: "b", sql: b }) === null
}

describe("the schema comparison", () => {
  test("matches a file whose history reached the baseline's schema", () => {
    expect(baselineDifference(fileWith(HISTORY), BASELINE)).toBeNull()
  })

  // Each change gives the file a schema the baseline does not create.
  const changes: [string, string, string][] = [
    ["a CHECK expression", '"revision" > 0));', '"revision" > 1));'],
    ["a default", "DEFAULT 'plain'", "DEFAULT 'fancy'"],
    ["a foreign key action", "ON DELETE cascade", "ON DELETE restrict"],
    [
      "a collation",
      "`name` text NOT NULL COLLATE NOCASE, `revision`",
      "`name` text NOT NULL, `revision`",
    ],
    ["a column type", "`quantity` integer NOT NULL", "`quantity` text NOT NULL"],
    ["a NOT NULL", "`list_id` text NOT NULL,", "`list_id` text,"],
    [
      "a unique index",
      "CREATE UNIQUE INDEX `list_name_unique` ON `list` (`name`);\nALTER",
      "CREATE INDEX `list_name_unique` ON `list` (`name`);\nALTER",
    ],
    ["a partial index's WHERE", '"item"."quantity" > 0', '"item"."quantity" > 1'],
    ["a trigger", "SET `kind` = 'touched'", "SET `kind` = 'TOUCHED'"],
    [
      "an extra table",
      "CREATE INDEX `item_list`",
      "CREATE TABLE extra (id text); CREATE INDEX `item_list`",
    ],
  ]
  test.each(changes)("finds %s", (_, from, to) => {
    expect(HISTORY).toContain(from)
    expect(baselineDifference(fileWith(HISTORY.replace(from, to)), BASELINE)).not.toBeNull()
  })

  // Clauses the pragmas do not report, each moved or changed rather than removed.
  test.each([
    [
      "a collation on another column",
      "CREATE TABLE t (a text COLLATE NOCASE, b text)",
      "CREATE TABLE t (a text, b text COLLATE NOCASE)",
    ],
    [
      "ON CONFLICT on another column",
      "CREATE TABLE t (a text NOT NULL ON CONFLICT REPLACE, b text NOT NULL)",
      "CREATE TABLE t (a text NOT NULL, b text NOT NULL ON CONFLICT REPLACE)",
    ],
    [
      "a generated column's expression",
      "CREATE TABLE t (a int, b int, c int GENERATED ALWAYS AS (a + b) STORED)",
      "CREATE TABLE t (a int, b int, c int GENERATED ALWAYS AS (a * b) STORED)",
    ],
    [
      "DEFERRABLE on a foreign key",
      "CREATE TABLE p (id text PRIMARY KEY); CREATE TABLE t (p text REFERENCES p (id) DEFERRABLE INITIALLY DEFERRED)",
      "CREATE TABLE p (id text PRIMARY KEY); CREATE TABLE t (p text REFERENCES p (id))",
    ],
    [
      "a virtual table's options",
      "CREATE VIRTUAL TABLE t USING fts5(a, tokenize='porter')",
      "CREATE VIRTUAL TABLE t USING fts5(a, tokenize='unicode61')",
    ],
    [
      "a primary key's collation",
      "CREATE TABLE t (name text, PRIMARY KEY (name COLLATE NOCASE))",
      "CREATE TABLE t (name text, PRIMARY KEY (name))",
    ],
    [
      "a primary key's order",
      "CREATE TABLE t (id text, PRIMARY KEY (id DESC))",
      "CREATE TABLE t (id text, PRIMARY KEY (id))",
    ],
    [
      "a descending unique constraint's collation",
      "CREATE TABLE t (a text, UNIQUE (a COLLATE NOCASE DESC))",
      "CREATE TABLE t (a text, UNIQUE (a DESC))",
    ],
    [
      "DEFERRABLE moved between two foreign keys on the same column",
      "CREATE TABLE p (id text PRIMARY KEY); CREATE TABLE q (id text PRIMARY KEY); CREATE TABLE t (a text REFERENCES p (id) DEFERRABLE INITIALLY DEFERRED, FOREIGN KEY (a) REFERENCES q (id))",
      "CREATE TABLE p (id text PRIMARY KEY); CREATE TABLE q (id text PRIMARY KEY); CREATE TABLE t (a text REFERENCES p (id), FOREIGN KEY (a) REFERENCES q (id) DEFERRABLE INITIALLY DEFERRED)",
    ],
    [
      "AUTOINCREMENT",
      "CREATE TABLE t (id integer PRIMARY KEY AUTOINCREMENT)",
      "CREATE TABLE t (id integer PRIMARY KEY)",
    ],
    [
      "spaces inside a string literal",
      "CREATE TABLE t (a text CHECK (a IN ('x  y', 'p , q')))",
      "CREATE TABLE t (a text CHECK (a IN ('x y', 'p,q')))",
    ],
    [
      "a parenthesis inside a string literal",
      "CREATE TABLE t (a text CHECK (a <> '('), b text CHECK (b > 0))",
      "CREATE TABLE t (a text CHECK (a <> '('), b text CHECK (b > 1))",
    ],
  ])("finds %s", (_, a, b) => {
    expect(same(a, b)).toBe(false)
  })

  test.each([
    [
      "spacing and keyword case",
      "CREATE TABLE t (a int CHECK (a>0))",
      "create table t (a INT check ( a > 0 ))",
    ],
    [
      "a unique constraint and a unique index",
      "CREATE TABLE t (a text, b text, UNIQUE (a, b))",
      "CREATE TABLE t (a text, b text); CREATE UNIQUE INDEX t_ab ON t (a, b)",
    ],
    ["column order", "CREATE TABLE t (a text, b int)", "CREATE TABLE t (b int, a text)"],
    [
      "AUTOINCREMENT on the column or in the PRIMARY KEY",
      "CREATE TABLE t (id integer PRIMARY KEY AUTOINCREMENT)",
      "CREATE TABLE t (id integer, PRIMARY KEY (id AUTOINCREMENT))",
    ],
  ])("ignores %s", (_, a, b) => {
    expect(same(a, b)).toBe(true)
  })

  test("names the first difference", () => {
    const file = fileWith(
      HISTORY.replace("`quantity` integer NOT NULL", "`quantity` text NOT NULL"),
    )
    expect(baselineDifference(file, BASELINE)).toMatch(/^table item differs: /)
  })

  test("blames a baseline that fails on its own, not the file", () => {
    expect(() =>
      baselineDifference(fileWith(HISTORY), { name: "x", sql: "CREATE TABLE (" }),
    ).toThrow(BaselineError)
  })
})

describe("adoptBaseline", () => {
  test("records the baseline and drops Drizzle's journal", () => {
    const file = fileWith(HISTORY)
    expect(adoptBaseline(file, BASELINE)).toEqual({
      kind: "adopted",
      baseline: BASELINE.name,
      // Kit 0.x wrote NOT NULL on a text key, and 1.0 leaves it off.
      keyDifferences: [
        "item.id is NOT NULL in the file and can hold NULL in the baseline",
        "list.id is NOT NULL in the file and can hold NULL in the baseline",
      ],
    })
    expect(file.prepare("SELECT name FROM d1_migrations").all()).toEqual([{ name: BASELINE.name }])
    expect(
      file.prepare("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get(),
    ).toBe(undefined)
  })

  test("reports a key that can hold NULL in the file only", () => {
    const baseline = {
      name: BASELINE.name,
      sql: "CREATE TABLE note (id text PRIMARY KEY NOT NULL, body text)",
    }
    expect(
      adoptBaseline(fileWith("CREATE TABLE note (id text PRIMARY KEY, body text)"), baseline),
    ).toMatchObject({
      kind: "adopted",
      keyDifferences: ["note.id can hold NULL in the file and is NOT NULL in the baseline"],
    })
    expect(adoptBaseline(fileWith(baseline.sql), baseline)).toMatchObject({ keyDifferences: [] })
  })

  test("leaves a different file as it was", () => {
    const file = fileWith(HISTORY.replace('"revision" > 0));', '"revision" > 1));'))
    expect(adoptBaseline(file, BASELINE).kind).toBe("different")
    expect(file.prepare("SELECT 1 FROM sqlite_master WHERE name = 'd1_migrations'").get()).toBe(
      undefined,
    )
    expect(
      file.prepare("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get(),
    ).not.toBe(undefined)
  })

  test("does nothing to a file that already has d1_migrations, or no tables", () => {
    expect(
      adoptBaseline(fileWith(`${HISTORY} CREATE TABLE d1_migrations (name text);`), BASELINE),
    ).toEqual({ kind: "not-needed" })
    expect(adoptBaseline(fileWith(""), BASELINE)).toEqual({ kind: "not-needed" })
  })
})
