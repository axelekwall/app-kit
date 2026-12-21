/**
 * The built package works where apps run it: installed from a packed tarball
 * into an app's `node_modules` and run on Node, which refuses to strip types
 * there (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`).
 *
 * The fixture is an app as the README's adoption steps leave it: the
 * dependency, `app-kit.json`, the markers, the toolchain pins and the bases by
 * package name. It runs the `app-kit` command, the managed tests sync writes
 * (the drift test imports `@axelekwall/app-kit/sync` from `node_modules`), and
 * `vp check` against the shared Vite+ configuration and the TypeScript base.
 *
 * Runs after `vp run build`, as the last step of `verify:full`.
 */

import { spawnSync } from "node:child_process"
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test"

const ROOT = join(import.meta.dirname, "../..")
const VP = join(ROOT, "node_modules/.bin/vp")
const KIT = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as {
  packageManager: string
  engines: { node: string }
  devDependencies: Record<string, string>
}

let directory: string | undefined
let app: string

/** `command` with the Node running this test first on the PATH, as the pinned one would be. */
function run(command: string, args: readonly string[], cwd: string) {
  const PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`
  // worker.yml's pull-request base is for app-kit's own check, not the fixture app's.
  const { APP_KIT_MIGRATIONS_BASE: _, APP_KIT_MIGRATIONS_SQUASH: __, ...env } = process.env
  const child = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...env, PATH } })
  return { code: child.status, output: `${child.stdout}${child.stderr}` }
}

/** `app-kit` through the shim pnpm links into the app's `node_modules/.bin`. */
function appKit(...args: string[]) {
  return run(join(app, "node_modules/.bin/app-kit"), args, app)
}

async function write(path: string, content: string) {
  await mkdir(dirname(join(app, path)), { recursive: true })
  await writeFile(join(app, path), content)
}

/** The newest modification time under `path`, in milliseconds. */
async function newest(path: string): Promise<number> {
  const entries = await readdir(path, { recursive: true, withFileTypes: true })
  const times = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => (await stat(join(entry.parentPath, entry.name))).mtimeMs),
  )
  return Math.max(0, ...times)
}

beforeAll(async () => {
  // A plain `vp test run` includes this project too; packing a missing or stale dist/ would
  // test something other than the source.
  const built = await newest(join(ROOT, "dist")).catch(() => 0)
  if (built < (await newest(join(ROOT, "src")))) {
    throw new Error("dist/ is missing or older than src/: run `vp run build` first.")
  }

  directory = await mkdtemp(join(tmpdir(), "app-kit-consumer-"))
  app = join(directory, "app")

  const pack = run(VP, ["pm", "pack", "--pack-destination", directory], ROOT)
  if (pack.code !== 0) throw new Error(`pack failed: ${pack.output}`)
  const tarball = (await readdir(directory)).find((name) => name.endsWith(".tgz"))
  if (tarball === undefined) throw new Error(`pack wrote no tarball: ${pack.output}`)

  // The app's toolchain is app-kit's own: the same pins, catalog and overrides.
  await mkdir(app)
  await copyFile(join(ROOT, "pnpm-workspace.yaml"), join(app, "pnpm-workspace.yaml"))
  await copyFile(join(ROOT, ".node-version"), join(app, ".node-version"))
  await copyFile(join(ROOT, "mise.toml"), join(app, "mise.toml"))
  await write(
    "package.json",
    `${JSON.stringify(
      {
        name: "consumer",
        private: true,
        type: "module",
        packageManager: KIT.packageManager,
        engines: KIT.engines,
        scripts: { check: "vp check", test: "vp test run", "kit:sync": "app-kit sync" },
        devDependencies: {
          "@axelekwall/app-kit": `file:../${tarball}`,
          "@types/node": KIT.devDependencies["@types/node"],
          "drizzle-orm": KIT.devDependencies["drizzle-orm"],
          hono: KIT.devDependencies.hono,
          "vite-plus": "catalog:",
          vitest: "catalog:",
        },
      },
      null,
      2,
    )}\n`,
  )
  await write("app-kit.json", "{}\n")
  const block = "<!-- template:agent-workflow begin -->\n<!-- template:agent-workflow end -->\n"
  await write(
    "AGENTS.md",
    [
      "# Consumer",
      "",
      "## Commands",
      "",
      "```",
      "vp run check",
      "vp run test",
      "vp run kit:sync",
      "```",
      "",
      block,
    ].join("\n"),
  )
  await write("CLAUDE.md", `@AGENTS.md\n\n${block}`)
  await write(
    "tsconfig.json",
    `${JSON.stringify({
      extends: "@axelekwall/app-kit/tsconfig.json",
      compilerOptions: { types: ["node"] },
      include: ["src", "tests", "scripts", "vite.config.ts"],
    })}\n`,
  )
  await write(
    "vite.config.ts",
    [
      'import { rmSync } from "node:fs"',
      'import { join } from "node:path"',
      "",
      'import { fmt, lint, workerPlugins } from "@axelekwall/app-kit/vite-plus"',
      'import { defineConfig, type Plugin } from "vite-plus"',
      "",
      "// Does what @cloudflare/vite-plugin does to its output when a config resolves as a build.",
      "const cloudflare = (): Plugin => ({",
      '  name: "cloudflare-stand-in",',
      "  configResolved(config) {",
      '    if (config.command === "build") {',
      '      rmSync(join(config.root, ".cloudflare/output"), { recursive: true, force: true })',
      "    }",
      "  },",
      "})",
      "",
      "export default defineConfig((env) => ({",
      "  fmt,",
      "  lint,",
      "  plugins: workerPlugins(env, () => [cloudflare()]),",
      '  test: { include: ["tests/**/*.test.ts"], server: { deps: { inline: ["@axelekwall/app-kit"] } } },',
      "}))",
      "",
    ].join("\n"),
  )
  await write("src/ok.ts", 'export const first = (values: string[]) => values[0] ?? ""\n')
  await write(
    "src/sqlite.ts",
    `import { DatabaseSync } from "node:sqlite"

import { constraintViolationOf, type AppDatabase } from "@axelekwall/app-kit/sqlite"
import { applyMigrations, nodeDatabase, openDatabase } from "@axelekwall/app-kit/sqlite/node"
import { temporaryDatabase } from "@axelekwall/app-kit/testing"
import { sql } from "drizzle-orm"

const INIT = { name: "1_init/migration.sql", sql: "CREATE TABLE t (id TEXT PRIMARY KEY)" }
const file = new DatabaseSync(":memory:")
applyMigrations(file, [INIT])
const db: AppDatabase = nodeDatabase(file)
try {
  const insert = sql\`INSERT INTO t VALUES ('a')\`
  await db.batch([db.run(insert), db.run(insert)])
} catch (error) {
  console.log(JSON.stringify(constraintViolationOf(error)?.kind))
}

const temporary = temporaryDatabase([INIT])
const opened = openDatabase(temporary.path, { create: false, migrations: [INIT] })
console.log(JSON.stringify(opened.ok && opened.value.applied))
if (opened.ok) opened.value.db.close()
temporary.dispose()
`,
  )

  await write(
    "tests/contract.test.ts",
    `import { DatabaseSync } from "node:sqlite"

import { nodeDatabase } from "@axelekwall/app-kit/sqlite/node"
import { describeDatabaseContract } from "@axelekwall/app-kit/sqlite/testing"

describeDatabaseContract("node:sqlite", async () => {
  const file = new DatabaseSync(":memory:")
  file.exec("PRAGMA foreign_keys = ON")
  return {
    db: nodeDatabase(file),
    exec: async (statements) => {
      for (const statement of statements) file.exec(statement)
    },
    limitsBoundParameters: false,
    dispose: async () => file.close(),
  }
})
`,
  )

  await write(
    "src/auth.ts",
    `import { join } from "node:path"

import { createAuth, useAuth } from "@axelekwall/app-kit/auth"
import { frameAncestorsNone, hostCheck } from "@axelekwall/app-kit/server"
import { readMigrations } from "@axelekwall/app-kit/sqlite/node"
import {
  authRequest,
  sessionCookieOf,
  TEST_MASTER_KEY,
  temporaryDatabase,
} from "@axelekwall/app-kit/testing"
import { Hono } from "hono"

const shipped = join(import.meta.dirname, "../node_modules/@axelekwall/app-kit/migrations/auth")
const database = temporaryDatabase(readMigrations(shipped))
const publicUrl = new URL("https://consumer.example.test")
const auth = await createAuth({
  db: database.db,
  masterKey: TEST_MASTER_KEY,
  publicUrl,
  app: "consumer",
})
const app = new Hono()
app.use(frameAncestorsNone())
app.use(hostCheck({ publicUrl, allowLoopback: false }))
useAuth(app, auth)
app.get("/api/status", (c) => c.json({ ok: true }))

const signIn = await app.fetch(
  authRequest(publicUrl, "/login", {
    method: "POST",
    body: new URLSearchParams({ key: TEST_MASTER_KEY }),
  }),
)
const cookie = sessionCookieOf(signIn) ?? ""
const page = await app.fetch(authRequest(publicUrl, "/access", { cookie }))
const html = await page.text()
console.log(
  signIn.status,
  signIn.headers.get("location"),
  page.status,
  html.includes("<title>Access · consumer</title>"),
)
console.log((await app.fetch(authRequest(publicUrl, "/api/status"))).status)
database.dispose()
`,
  )

  const install = run(VP, ["install", "--prefer-offline"], app)
  if (install.code !== 0) throw new Error(`install failed: ${install.output}`)
}, 120_000)

afterAll(async () => {
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
})

describe("the built package in an app", () => {
  test("ships the managed files, with the hook executable", async () => {
    const installed = join(app, "node_modules/@axelekwall/app-kit")
    for (const path of [".claude/settings.json", "AGENTS.md", "tests/app-kit.test.ts"]) {
      expect((await stat(join(installed, path))).isFile()).toBe(true)
    }
    expect((await stat(join(installed, ".githooks/pre-push"))).mode & 0o111).not.toBe(0)
  })

  test("runs app-kit check-migrations on Node", async () => {
    await mkdir(join(app, "migrations/20261201000000_init"), { recursive: true })
    await write(
      "migrations/20261201000000_init/migration.sql",
      "CREATE TABLE t (id text PRIMARY KEY NOT NULL);\n",
    )
    try {
      const passed = appKit("check-migrations")
      expect(passed.output).toBe(
        "History not checked: this is not a git repository.\n1 migration(s) in migrations pass the check.\n",
      )
      expect(passed.code).toBe(0)
      await write("migrations/20261201000000_init/migration.sql", "PRAGMA foreign_keys=OFF;\n")
      const failed = appKit("check-migrations")
      expect(failed.output).toContain("sets PRAGMA foreign_keys")
      expect(failed.code).toBe(1)
    } finally {
      await rm(join(app, "migrations"), { recursive: true })
    }
  })

  test("runs the app-kit command on Node: check, sync, then check again", () => {
    const before = appKit("check")
    expect(before.output).toContain("scripts/pr-reviews.ts: missing")
    expect(before.code).toBe(1)

    const synced = appKit("sync")
    expect(synced.output).toContain("Wrote")
    expect(synced.code).toBe(0)

    const after = appKit("check")
    expect(after.output).toBe("In step with app-kit.\n")
    expect(after.code).toBe(0)
  })

  test("passes the managed tests sync wrote and the published database suite", () => {
    const tests = run(VP, ["test", "run", "--reporter=verbose"], app)
    expect(tests.output).toContain("is in step with the installed app-kit")
    expect(tests.output).toMatch(/the database contract on node:sqlite.*changes\(\) = 1 skips/)
    expect(tests.output).not.toContain("ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING")
    expect(tests.code).toBe(0)
  })

  test("runs /sqlite, /sqlite/node and /testing on Node, with the app's drizzle-orm", () => {
    const sqlite = run(process.execPath, ["src/sqlite.ts"], app)
    expect(sqlite.output).toBe('"primary-key"\n[]\n')
    expect(sqlite.code).toBe(0)
  })

  test("runs /auth and /server on Node, on tables from the shipped migration", () => {
    const auth = run(process.execPath, ["src/auth.ts"], app)
    expect(auth.output).toBe("303 /access 200 true\n401\n")
    expect(auth.code).toBe(0)
  })

  test("keeps the Workers-side exports free of Node and Workers modules, chunks included", async () => {
    const dist = join(app, "node_modules/@axelekwall/app-kit/dist")
    const seen = new Set<string>()
    const runtime: string[] = []
    const pending = ["sqlite.mjs", "sqlite/d1.mjs", "sqlite/testing.mjs", "server.mjs", "auth.mjs"]
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (seen.has(file)) continue
      seen.add(file)
      const source = await readFile(join(dist, file), "utf8")
      for (const [, specifier = ""] of source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)) {
        if (specifier.startsWith(".")) pending.push(join(dirname(file), specifier))
        else if (/^(node:|cloudflare:)/.test(specifier)) runtime.push(`${file}: ${specifier}`)
      }
    }
    expect(seen.size).toBeGreaterThan(3)
    expect(runtime).toEqual([])
  })

  test("leaves the Cloudflare Vitest plugin to the app", async () => {
    // The app here has no plugin installed, so the export is resolved, not imported.
    const resolved = run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'console.log(import.meta.resolve("@axelekwall/app-kit/sqlite/vitest"))',
      ],
      app,
    )
    const entry = fileURLToPath(resolved.output.trim())
    expect(entry).toMatch(/dist[\\/]sqlite[\\/]vitest\.mjs$/)
    expect(await readFile(entry, "utf8")).toMatch(/from "@cloudflare\/vitest-plugin"/)
    const types = await readFile(entry.replace(/\.mjs$/, ".d.mts"), "utf8")
    expect(types).toContain("d1TestMigrations")
  })

  test("keeps the Worker build through vp check, with the plugin only in the build", async () => {
    const output = join(app, ".cloudflare/output/v1/config.json")
    await write(".cloudflare/output/v1/config.json", "{}\n")
    await write("index.html", "<!doctype html>\n<title>consumer</title>\n")
    try {
      // vp check loads vite.config.ts as a build in development mode, as Oxlint and Oxfmt do.
      const check = run(VP, ["check", "src"], app)
      expect(check.code, check.output).toBe(0)
      expect((await stat(output)).isFile()).toBe(true)
      // The production build is where the gate lets the plugin in, and it empties the output.
      const build = run(VP, ["build"], app)
      expect(build.code, build.output).toBe(0)
      await expect(stat(output)).rejects.toThrow("ENOENT")
    } finally {
      for (const path of [".cloudflare", "dist", "index.html"]) {
        await rm(join(app, path), { recursive: true, force: true })
      }
    }
  })

  test("formats to the shared Vite+ configuration", async () => {
    // Oxfmt's default adds semicolons; the shared configuration leaves them out.
    await write("src/semicolon.ts", "export const s = 1;\n")
    try {
      const check = run(VP, ["check", "src"], app)
      expect(check.output).toContain("semicolon.ts")
      expect(check.code).not.toBe(0)
    } finally {
      await rm(join(app, "src/semicolon.ts"))
    }
  })

  test("type-checks against the TypeScript base by package name", async () => {
    const clean = run(VP, ["check", "src"], app)
    expect(clean.code, clean.output).toBe(0)

    // noUncheckedIndexedAccess, from the base, makes the element `number | undefined`.
    await write("src/bad.ts", "export const n: number = [1][0]\n")
    try {
      const check = run(VP, ["check", "src"], app)
      expect(check.output).toContain("bad.ts")
      expect(check.code).not.toBe(0)
    } finally {
      await rm(join(app, "src/bad.ts"))
    }
  })
})
