#!/usr/bin/env node
/**
 * The `app-kit` command.
 *
 *   app-kit sync     write the shared agent workflow into the app in this directory
 *   app-kit check    report what sync would change, and exit 1 if anything would
 *   app-kit check-migrations [--dir <folder>] [--base <ref>] [--squash] [--rows <file>]
 *                    check the migrations folder against the migration standard,
 *                    and exit 1 on any problem
 *   app-kit check-foreign-keys <database>
 *                    run PRAGMA foreign_key_check on a D1 database through cf,
 *                    and exit 1 on any violation
 */

import {
  CHECK_FOREIGN_KEYS_USAGE,
  checkForeignKeys,
  CheckForeignKeysRefusal,
  describeViolations,
  parseCheckForeignKeys,
} from "./check-foreign-keys.ts"
import {
  CHECK_MIGRATIONS_USAGE,
  checkMigrations,
  CheckMigrationsRefusal,
  describeProblems,
  parseCheckMigrations,
} from "./check-migrations.ts"
import { type Drift, drift, SyncRefusal, sync } from "./sync.ts"

const USAGE = `Usage: app-kit <sync|check>\n       ${CHECK_MIGRATIONS_USAGE}\n       ${CHECK_FOREIGN_KEYS_USAGE}`

function describe(change: Drift): string {
  const what = {
    missing: "missing",
    content: "differs",
    mode: "not executable",
    stale: "no longer written (sync removes it)",
  }[change.reason]
  return `  ${change.path}: ${what}`
}

const [command, ...rest] = process.argv.slice(2)

if (command === "check-migrations") {
  const options = parseCheckMigrations(rest, process.env)
  if (typeof options === "string") {
    console.error(`app-kit check-migrations: ${options}\nUsage: ${CHECK_MIGRATIONS_USAGE}`)
    process.exit(2)
  }
  try {
    const { migrations, problems } = checkMigrations(process.cwd(), options)
    if (problems.length > 0) {
      console.error(
        `${problems.length} problem(s) in ${options.dir}:\n${describeProblems(problems)}`,
      )
      process.exit(1)
    }
    console.log(`${migrations} migration(s) in ${options.dir} pass the check.`)
    process.exit(0)
  } catch (error) {
    if (!(error instanceof CheckMigrationsRefusal)) throw error
    console.error(`app-kit check-migrations: ${error.message}`)
    process.exit(1)
  }
}

if (command === "check-foreign-keys") {
  const options = parseCheckForeignKeys(rest)
  if (typeof options === "string") {
    console.error(`app-kit check-foreign-keys: ${options}\nUsage: ${CHECK_FOREIGN_KEYS_USAGE}`)
    process.exit(2)
  }
  try {
    const violations = checkForeignKeys(options.database)
    if (violations.length > 0) {
      console.error(
        `${violations.length} broken reference(s) in ${options.database}. The migrations are applied; fix them forward:\n${describeViolations(violations)}`,
      )
      process.exit(1)
    }
    console.log(`No broken references in ${options.database}.`)
    process.exit(0)
  } catch (error) {
    if (!(error instanceof CheckForeignKeysRefusal)) throw error
    console.error(`app-kit check-foreign-keys: ${error.message}`)
    process.exit(1)
  }
}

if (rest.length > 0 || (command !== "sync" && command !== "check")) {
  console.error(USAGE)
  process.exit(2)
}

const app = process.cwd()
try {
  if (command === "sync") {
    const changed = await sync(app)
    if (changed.length === 0) console.log("In step with app-kit; nothing written.")
    else console.log(`Wrote ${changed.length} file(s):\n${changed.map(describe).join("\n")}`)
  } else {
    const changes = await drift(app)
    if (changes.length === 0) {
      console.log("In step with app-kit.")
    } else {
      console.error(
        `Out of step with app-kit; \`app-kit sync\` would write:\n${changes.map(describe).join("\n")}`,
      )
      process.exit(1)
    }
  }
} catch (error) {
  if (!(error instanceof SyncRefusal)) throw error
  console.error(`app-kit ${command}: ${error.message}`)
  process.exit(1)
}
