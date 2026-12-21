import { describe, expect, test } from "vite-plus/test"

import type { Migration } from "./migrations.ts"
import { checkPrimaryKeys, replayMigrations, SuppliedRowsError } from "./replay.ts"

const BREAK = "\n--> statement-breakpoint\n"
const migration = (name: string, ...statements: string[]): Migration => ({
  name: `${name}/migration.sql`,
  sql: statements.join(BREAK),
})

/** A parent, a child that references it, and a grandchild that references the child. */
const tree = (action: string) =>
  migration(
    "20260101000000_init",
    "CREATE TABLE `parent` (`id` text PRIMARY KEY, `name` text NOT NULL);",
    `CREATE TABLE \`child\` (\`id\` text PRIMARY KEY, \`parent_id\` text NOT NULL REFERENCES \`parent\`(\`id\`)${action});`,
    "CREATE TABLE `grandchild` (`id` text PRIMARY KEY, `child_id` text NOT NULL REFERENCES `child`(`id`) ON DELETE CASCADE);",
  )

/** Drizzle Kit's rebuild of `parent`, without its PRAGMA foreign_keys lines. */
const kitRebuild = (around?: readonly [string, string]) =>
  migration(
    "20260102000000_rebuild",
    ...(around === undefined ? [] : [around[0]]),
    "CREATE TABLE `__new_parent` (`id` text PRIMARY KEY, `name` text NOT NULL, `note` text);",
    "INSERT INTO `__new_parent`(`id`, `name`) SELECT `id`, `name` FROM `parent`;",
    "DROP TABLE `parent`;",
    "ALTER TABLE `__new_parent` RENAME TO `parent`;",
    ...(around === undefined ? [] : [around[1]]),
  )

/** Drizzle Kit's rebuild of any table, with its new definition and copied columns. */
const kitRebuildOf = (table: string, definition: string, columns: string) =>
  migration(
    "20260102000000_rebuild",
    `CREATE TABLE \`__new_${table}\` (${definition});`,
    `INSERT INTO \`__new_${table}\`(${columns}) SELECT ${columns} FROM \`${table}\`;`,
    `DROP TABLE \`${table}\`;`,
    `ALTER TABLE \`__new_${table}\` RENAME TO \`${table}\`;`,
  )

const DEFER: [string, string] = [
  "PRAGMA defer_foreign_keys = on;",
  "PRAGMA defer_foreign_keys = off;",
]

describe("replayMigrations", () => {
  test("passes additive migrations, triggers included", () => {
    expect(
      replayMigrations([
        tree(" ON DELETE CASCADE"),
        migration(
          "20260102000000_more",
          "ALTER TABLE `child` ADD `quantity` integer DEFAULT 0 NOT NULL;",
          "CREATE INDEX `child_parent` ON `child` (`parent_id`);",
          "CREATE TRIGGER `touch` AFTER UPDATE ON `parent` BEGIN UPDATE `child` SET `quantity` = `quantity` + 1 WHERE `parent_id` = NEW.`id`; END;",
        ),
      ]),
    ).toEqual([])
  })

  test("finds Kit's rebuild of a parent referenced with ON DELETE CASCADE deleting rows", () => {
    const problems = replayMigrations([tree(" ON DELETE CASCADE"), kitRebuild()])
    expect(problems.map((problem) => problem.message)).toEqual([
      "deletes 1 of 1 rows from child",
      "deletes 1 of 1 rows from grandchild",
    ])
    expect(problems[0]).toMatchObject({
      rule: "replay",
      migration: "20260102000000_rebuild/migration.sql",
    })
  })

  test("finds the same rebuild deleting rows under defer_foreign_keys", () => {
    expect(replayMigrations([tree(" ON DELETE CASCADE"), kitRebuild(DEFER)])).toHaveLength(2)
  })

  test("finds Kit's rebuild of a parent referenced without an action failing", () => {
    expect(replayMigrations([tree(""), kitRebuild()])).toEqual([
      expect.objectContaining({
        rule: "replay",
        message: expect.stringMatching(/^statement 3 fails .*FOREIGN KEY constraint failed/),
      }),
    ])
  })

  test("passes the rebuild of a parent referenced without an action under defer_foreign_keys", () => {
    expect(replayMigrations([tree(""), kitRebuild(DEFER)])).toEqual([])
  })

  test("passes the subtree rebuild of a parent referenced with ON DELETE CASCADE", () => {
    const subtree = migration(
      "20260102000000_subtree",
      "CREATE TABLE `__new_parent` (`id` text PRIMARY KEY, `name` text NOT NULL, `note` text);",
      "CREATE TABLE `__new_child` (`id` text PRIMARY KEY, `parent_id` text NOT NULL REFERENCES `__new_parent`(`id`) ON DELETE CASCADE);",
      "CREATE TABLE `__new_grandchild` (`id` text PRIMARY KEY, `child_id` text NOT NULL REFERENCES `__new_child`(`id`) ON DELETE CASCADE);",
      "INSERT INTO `__new_parent`(`id`, `name`) SELECT `id`, `name` FROM `parent`;",
      "INSERT INTO `__new_child` SELECT * FROM `child`;",
      "INSERT INTO `__new_grandchild` SELECT * FROM `grandchild`;",
      "DROP TABLE `grandchild`;",
      "DROP TABLE `child`;",
      "DROP TABLE `parent`;",
      "ALTER TABLE `__new_parent` RENAME TO `parent`;",
      "ALTER TABLE `__new_child` RENAME TO `child`;",
      "ALTER TABLE `__new_grandchild` RENAME TO `grandchild`;",
    )
    expect(replayMigrations([tree(" ON DELETE CASCADE"), subtree])).toEqual([])
  })

  test("finds a broken reference that defer_foreign_keys = off discards", () => {
    const broken = migration(
      "20260102000000_broken",
      "PRAGMA defer_foreign_keys = on;",
      "INSERT INTO `child` VALUES ('orphan', 'missing');",
      "PRAGMA defer_foreign_keys = off;",
    )
    expect(replayMigrations([tree(""), broken]).map((problem) => problem.message)).toEqual([
      "leaves 1 broken references: child → parent (key 0)",
    ])
  })

  test("reports a table whose CHECK refuses the generated row, until a row is supplied", () => {
    const init = migration(
      "20260101000000_init",
      "CREATE TABLE `list` (`id` text PRIMARY KEY, `kind` text NOT NULL CHECK (`kind` GLOB 'pl*'));",
      "CREATE TABLE `item` (`id` text PRIMARY KEY, `list_id` text NOT NULL REFERENCES `list`(`id`) ON DELETE CASCADE);",
    )
    const rebuild = migration(
      "20260102000000_rebuild",
      "CREATE TABLE `__new_list` (`id` text PRIMARY KEY, `kind` text NOT NULL);",
      "INSERT INTO `__new_list` SELECT * FROM `list`;",
      "DROP TABLE `list`;",
      "ALTER TABLE `__new_list` RENAME TO `list`;",
    )
    expect(replayMigrations([init, rebuild]).map((problem) => problem.rule)).toEqual([
      "untestable",
      "untestable",
    ])
    expect(
      replayMigrations([init, rebuild], { rows: "INSERT INTO main.`list` VALUES ('l', 'plain');" }),
    ).toEqual([expect.objectContaining({ message: "deletes 1 of 1 rows from item" })])
  })

  test("seeds a table whose CHECKs list the values a column takes", () => {
    const init = migration(
      "20260101000000_init",
      `CREATE TABLE \`list\` (
        \`id\` text PRIMARY KEY,
        \`kind\` text NOT NULL,
        \`level\` integer NOT NULL CHECK (\`level\` in (-10, 20)),
        \`owner\` text NOT NULL CHECK (owner IN ('it''s me')),
        CONSTRAINT "list_kind" CHECK("list"."kind" IN ('plain', 'fancy'))
      );`,
      "CREATE TABLE `item` (`id` text PRIMARY KEY, `list_id` text NOT NULL REFERENCES `list`(`id`) ON DELETE CASCADE);",
    )
    const rebuild = kitRebuildOf(
      "list",
      "`id` text PRIMARY KEY, `kind` text NOT NULL, `level` integer NOT NULL, `owner` text NOT NULL",
      "`id`, `kind`, `level`, `owner`",
    )
    // The rows are there, so the rebuild's cascade is found.
    expect(replayMigrations([init, rebuild]).map((problem) => problem.message)).toEqual([
      "deletes 1 of 1 rows from item",
    ])
  })

  test.each([
    ["an integer past 2^53", "`kind` integer NOT NULL CHECK (`kind` IN (9007199254740993))"],
    ["integers in a text column", "`kind` text NOT NULL CHECK (`kind` IN (1, 2))"],
    ["a value beside a default", "`kind` text NOT NULL DEFAULT 'old' CHECK (`kind` IN ('new'))"],
  ])("seeds a table whose CHECK lists %s", (_, column) => {
    const init = migration("20260101000000_init", `CREATE TABLE \`list\` (${column});`)
    const next = migration(
      "20260102000000_next",
      "CREATE TABLE `one` (`n` integer CHECK (`n` = 1));",
      "INSERT INTO `one` SELECT count(*) FROM `list`;",
    )
    expect(replayMigrations([init, next])).toEqual([])
  })

  test.each([
    ["excludes the listed values", "`kind` NOT IN ('plain') AND `kind` GLOB 'pl*'"],
    ["lists expressions", "`kind` IN ('pl' || 'ain')"],
  ])("reports a table whose CHECK %s", (_, check) => {
    const init = migration(
      "20260101000000_init",
      `CREATE TABLE \`list\` (\`id\` text PRIMARY KEY, \`kind\` text NOT NULL CHECK (${check}));`,
    )
    const next = migration("20260102000000_next", "CREATE TABLE `other` (`id` text PRIMARY KEY);")
    expect(replayMigrations([init, next])).toEqual([
      expect.objectContaining({ rule: "untestable" }),
    ])
  })

  test("refuses supplied rows that are not inserts", () => {
    expect(() => replayMigrations([], { rows: "DELETE FROM list;" })).toThrow(SuppliedRowsError)
  })

  test("finds Kit's rebuild clearing references through ON DELETE SET NULL", () => {
    const init = migration(
      "20260101000000_init",
      "CREATE TABLE `parent` (`id` text PRIMARY KEY, `name` text NOT NULL);",
      "CREATE TABLE `child` (`id` text PRIMARY KEY, `parent_id` text REFERENCES `parent`(`id`) ON DELETE SET NULL);",
    )
    expect(replayMigrations([init, kitRebuild()]).map((problem) => problem.message)).toEqual([
      "clears 1 of 1 references in child (parent_id)",
    ])
  })

  test("finds references reset to a non-null default through ON DELETE SET DEFAULT", () => {
    const init = migration(
      "20260101000000_init",
      "CREATE TABLE `parent` (`id` text PRIMARY KEY);",
      "CREATE TABLE `child` (`id` text PRIMARY KEY, `parent_id` text NOT NULL DEFAULT 'none' REFERENCES `parent`(`id`) ON DELETE SET DEFAULT);",
      "INSERT INTO `parent` VALUES ('real'), ('none');",
    )
    const prune = migration("20260102000000_prune", "DELETE FROM `parent` WHERE `id` = 'real';")
    expect(replayMigrations([init, prune]).map((problem) => problem.message)).toEqual([
      "clears 1 of 1 references in child (parent_id)",
    ])
  })

  test("follows a child renamed before its parent's rebuild", () => {
    const rebuild = kitRebuild()
    const renamed = {
      ...rebuild,
      sql: `ALTER TABLE \`child\` RENAME TO \`renamed_child\`;${BREAK}${rebuild.sql}`,
    }
    expect(
      replayMigrations([tree(" ON DELETE CASCADE"), renamed]).map((problem) => problem.message),
    ).toEqual(["deletes 1 of 1 rows from child", "deletes 1 of 1 rows from grandchild"])
  })

  test("seeds a child whose foreign key spells the parent's columns in another case", () => {
    const init = migration(
      "20260101000000_init",
      "CREATE TABLE `parent` (`ID` integer PRIMARY KEY, `Name` text NOT NULL, UNIQUE (`Name`));",
      "CREATE TABLE `child` (`id` integer PRIMARY KEY, `Parent_Name` text NOT NULL, FOREIGN KEY (`parent_name`) REFERENCES `parent`(`name`) ON DELETE CASCADE);",
    )
    expect(
      replayMigrations([
        init,
        kitRebuildOf(
          "parent",
          "`ID` integer PRIMARY KEY, `Name` text NOT NULL, UNIQUE (`Name`)",
          "`ID`, `Name`",
        ),
      ]).map((problem) => problem.message),
    ).toEqual(["deletes 1 of 1 rows from child"])
  })

  test("leaves rows a migration deletes or updates itself to it", () => {
    expect(
      replayMigrations([
        tree(" ON DELETE CASCADE"),
        migration(
          "20260102000000_prune",
          "DELETE FROM `grandchild`;",
          "WITH doomed AS (SELECT id FROM child) DELETE FROM main.child WHERE id IN doomed;",
        ),
      ]),
    ).toEqual([])
  })

  test("still finds a cascade into a table the migration only updates", () => {
    const backfill = kitRebuild()
    expect(
      replayMigrations([
        tree(" ON DELETE CASCADE"),
        { ...backfill, sql: `UPDATE \`child\` SET \`id\` = \`id\`;${BREAK}${backfill.sql}` },
      ]).map((problem) => problem.message),
    ).toEqual(["deletes 1 of 1 rows from child", "deletes 1 of 1 rows from grandchild"])
  })

  test("seeds around a migration's own rows with id 1, and skips FTS5's tables", () => {
    expect(
      replayMigrations([
        migration(
          "20260101000000_init",
          "CREATE TABLE `kind` (`id` integer PRIMARY KEY, `name` text NOT NULL);",
          "CREATE VIRTUAL TABLE `search` USING fts5(`body`);",
        ),
        migration("20260102000000_seed", "INSERT INTO `kind` VALUES (1, 'plain');"),
      ]),
    ).toEqual([])
  })

  test("goes on after a migration with a problem, and stops after one that fails", () => {
    const problems = replayMigrations([
      tree(" ON DELETE CASCADE"),
      kitRebuild(),
      migration("20260103000000_broken", "ALTER TABLE `nowhere` ADD `x` text;"),
      migration("20260104000000_after", "ALTER TABLE `nowhere` ADD `y` text;"),
    ])
    expect(problems.map((problem) => problem.migration)).toEqual([
      "20260102000000_rebuild/migration.sql",
      "20260102000000_rebuild/migration.sql",
      "20260103000000_broken/migration.sql",
    ])
  })
})

describe("checkPrimaryKeys", () => {
  const keys = (...migrations: Migration[]) =>
    checkPrimaryKeys(migrations).map(
      ({ migration: name, message }) => `${name?.split("/")[0]}: ${message.split(" ")[0]}`,
    )

  test("names the text and blob keys that can hold NULL, under the migration that left them so", () => {
    expect(
      keys(
        migration(
          "20260101000000_init",
          "CREATE TABLE `a` (`id` text PRIMARY KEY);",
          "CREATE TABLE `b` (`id` blob PRIMARY KEY NOT NULL);",
          "CREATE TABLE `pair` (`x` text NOT NULL, `y` text, PRIMARY KEY (`x`, `y`));",
        ),
        // A rebuild by Drizzle Kit 1.0 drops the NOT NULL again.
        kitRebuildOf("b", "`id` blob PRIMARY KEY", "`id`"),
      ),
    ).toEqual([
      "20260101000000_init: a.id",
      "20260101000000_init: pair.y",
      "20260102000000_rebuild: b.id",
    ])
  })

  test("names the rebuild that kept a key nullable, not the migration before it", () => {
    expect(
      keys(
        migration("20260101000000_init", "CREATE TABLE `a` (`id` text PRIMARY KEY);"),
        kitRebuildOf("a", "`id` text PRIMARY KEY, `note` text", "`id`"),
        migration("20260103000000_more", "ALTER TABLE `a` ADD `more` text;"),
      ),
    ).toEqual(["20260102000000_rebuild: a.id"])
  })

  test("applies foreign key actions, so a reused id does not stop it", () => {
    expect(
      keys(
        migration(
          "20260101000000_init",
          "CREATE TABLE `p` (`id` integer PRIMARY KEY);",
          "CREATE TABLE `c` (`id` text PRIMARY KEY, `p` integer REFERENCES `p`(`id`) ON DELETE CASCADE);",
          "INSERT INTO `p` VALUES (1), (2);",
          "INSERT INTO `c` VALUES ('c', 1);",
          "DELETE FROM `p` WHERE `id` = 1;",
          "INSERT INTO `c` VALUES ('c', 2);",
        ),
      ),
    ).toEqual(["20260101000000_init: c.id"])
  })

  test("passes keys SQLite keeps NULL out of", () => {
    expect(
      keys(
        migration(
          "20260101000000_init",
          "CREATE TABLE `rowid` (`id` integer PRIMARY KEY);",
          "CREATE TABLE `text` (`id` text PRIMARY KEY NOT NULL);",
          "CREATE TABLE `strict` (`id` text PRIMARY KEY) STRICT;",
          "CREATE TABLE `without` (`id` text PRIMARY KEY) WITHOUT ROWID;",
        ),
      ),
    ).toEqual([])
  })

  test("is satisfied by a later rebuild with NOT NULL", () => {
    expect(
      keys(
        migration("20260101000000_init", "CREATE TABLE `a` (`id` text PRIMARY KEY);"),
        kitRebuildOf("a", "`id` text PRIMARY KEY NOT NULL", "`id`"),
      ),
    ).toEqual([])
  })
})
