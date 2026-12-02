import { DatabaseSync } from "node:sqlite"

import { afterEach, describe, expect, test } from "vite-plus/test"

import { adoptBaseline, baselineDifference } from "./adopt.ts"
import type { Migration } from "./migrations.ts"

/** A baseline as Drizzle Kit 1.0 writes one. */
const BASELINE: Migration = {
  name: "20261201000000_baseline/migration.sql",
  sql: `CREATE TABLE \`list\` (
	\`id\` text PRIMARY KEY,
	\`name\` text NOT NULL COLLATE NOCASE,
	\`kind\` text DEFAULT 'plain' NOT NULL,
	\`revision\` integer DEFAULT 1 NOT NULL,
	CONSTRAINT \`list_revision_positive\` CHECK(\`list\`.\`revision\` > 0)
);
--> statement-breakpoint
CREATE TABLE \`item\` (
	\`id\` text PRIMARY KEY,
	\`list_id\` text NOT NULL,
	\`quantity\` integer NOT NULL,
	CONSTRAINT \`fk_item_list_id_list_id_fk\` FOREIGN KEY (\`list_id\`) REFERENCES \`list\`(\`id\`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`list_name_unique\` ON \`list\` (\`name\`);
--> statement-breakpoint
CREATE INDEX \`item_list\` ON \`item\` (\`list_id\`) WHERE \`quantity\` > 0;
--> statement-breakpoint
CREATE TRIGGER \`list_touch\` AFTER UPDATE ON \`list\` BEGIN UPDATE \`list\` SET \`kind\` = 'touched' WHERE \`id\` = NEW.\`id\` AND 0; END;`,
}

/**
 * The same schema reached the way an old history reaches it, as Kit 0.x wrote
 * it: columns added later, a rebuild through `__new_list`, other quoting and
 * spacing, NOT NULL on the primary key, and an unnamed foreign key.
 */
const HISTORY = `
CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric);
CREATE TABLE "list" ("id" text PRIMARY KEY NOT NULL, "name" text NOT NULL COLLATE NOCASE);
CREATE TABLE item (id text PRIMARY KEY NOT NULL, list_id text NOT NULL, quantity integer NOT NULL, FOREIGN KEY (list_id) REFERENCES list(id) ON DELETE cascade);
ALTER TABLE list ADD revision integer DEFAULT 1 NOT NULL;
CREATE TABLE __new_list (id text PRIMARY KEY NOT NULL, name text NOT NULL COLLATE NOCASE, revision integer DEFAULT 1 NOT NULL, CONSTRAINT "list_revision_positive" CHECK("__new_list"."revision" > 0));
INSERT INTO __new_list SELECT id, name, revision FROM list;
DROP TABLE list;
ALTER TABLE __new_list RENAME TO list;
ALTER TABLE list ADD kind text DEFAULT 'plain' NOT NULL;
CREATE   UNIQUE INDEX "list_name_unique" ON "list" ("name");
CREATE INDEX item_list ON item (list_id) WHERE quantity > 0;
CREATE TRIGGER list_touch AFTER UPDATE ON list BEGIN UPDATE list SET kind = 'touched' WHERE id = NEW.id AND 0; END;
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

describe("the schema comparison", () => {
  test("matches a file whose history reached the baseline's schema", () => {
    expect(baselineDifference(fileWith(HISTORY), BASELINE)).toBeNull()
  })

  // Each change gives the file a schema the baseline does not create.
  const changes: [string, string, string][] = [
    ["a CHECK expression", "> 0));", "> 1));"],
    ["a default", "kind text DEFAULT 'plain'", "kind text DEFAULT 'fancy'"],
    ["a foreign key action", "ON DELETE cascade", "ON DELETE restrict"],
    ["a collation", "name text NOT NULL COLLATE NOCASE, revision", "name text NOT NULL, revision"],
    ["a column type", "quantity integer NOT NULL", "quantity text NOT NULL"],
    ["a NOT NULL", "list_id text NOT NULL,", "list_id text,"],
    ["a unique index", "CREATE   UNIQUE INDEX", "CREATE INDEX"],
    ["a partial index's WHERE", "WHERE quantity > 0", "WHERE quantity > 1"],
    ["a trigger", "SET kind = 'touched'", "SET kind = 'TOUCHED'"],
    ["a missing index", 'CREATE   UNIQUE INDEX "list_name_unique" ON "list" ("name");', ""],
    [
      "an extra table",
      "CREATE INDEX item_list",
      "CREATE TABLE extra (id text); CREATE INDEX item_list",
    ],
  ]
  test.each(changes)("finds %s", (_, from, to) => {
    expect(HISTORY).toContain(from)
    expect(baselineDifference(fileWith(HISTORY.replace(from, to)), BASELINE)).not.toBeNull()
  })

  test("names the first difference", () => {
    const file = fileWith(HISTORY.replace("quantity integer NOT NULL", "quantity text NOT NULL"))
    expect(baselineDifference(file, BASELINE)).toMatch(/^table item differs: /)
  })
})

describe("adoptBaseline", () => {
  test("records the baseline and drops Drizzle's journal", () => {
    const file = fileWith(HISTORY)
    expect(adoptBaseline(file, BASELINE)).toEqual({ kind: "adopted", baseline: BASELINE.name })
    expect(file.prepare("SELECT name FROM d1_migrations").all()).toEqual([{ name: BASELINE.name }])
    expect(
      file.prepare("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get(),
    ).toBe(undefined)
  })

  test("leaves a different file as it was", () => {
    const file = fileWith(HISTORY.replace("> 0));", "> 1));"))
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
    ).toEqual({
      kind: "not-needed",
    })
    expect(adoptBaseline(fileWith(""), BASELINE)).toEqual({ kind: "not-needed" })
  })
})
