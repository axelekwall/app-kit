import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"
import { parse as parseYaml } from "yaml"

import {
  formattedJson,
  ciWorkflow,
  drift,
  KIT_ROOT,
  parseConfig,
  replaceBlock,
  SyncRefusal,
  sync,
} from "./sync.ts"

const BLOCK = [
  "<!--",
  "  template:agent-workflow begin",
  "  An old comment.",
  "-->",
  "",
  "An old shared section.",
  "",
  "<!-- template:agent-workflow end -->",
].join("\n")

const WORKFLOW = parseYaml(
  await readFile(join(KIT_ROOT, ".github/workflows/worker.yml"), "utf8"),
) as { on: { workflow_call: { inputs: Record<string, { required?: boolean }> } } }
const INPUTS = WORKFLOW.on.workflow_call.inputs

type Caller = {
  jobs: { ci: { uses: string; permissions: Record<string, string>; with: Record<string, unknown> } }
}

let app: string

async function write(path: string, content: string) {
  await mkdir(dirname(join(app, path)), { recursive: true })
  await writeFile(join(app, path), content)
}

async function read(path: string): Promise<string> {
  return readFile(join(app, path), "utf8")
}

async function kitBlock(path: string): Promise<string> {
  const text = await readFile(join(KIT_ROOT, path), "utf8")
  const start = text.indexOf("<!--\n  template:agent-workflow begin")
  const endMarker = "<!-- template:agent-workflow end -->"
  return text.slice(start, text.indexOf(endMarker) + endMarker.length)
}

/** An app that has adopted the markers but never synced. */
async function staleApp() {
  await write("app-kit.json", JSON.stringify({ permissions: { allow: ["Bash(make *)"] } }))
  await write("AGENTS.md", `# An app\n\nIts own rules.\n\n${BLOCK}\n\nA trailing note.\n`)
  await write("CLAUDE.md", `@AGENTS.md\n\n${BLOCK}\n`)
}

beforeEach(async () => {
  app = await mkdtemp(join(tmpdir(), "app-kit-sync-"))
})

afterEach(async () => {
  await rm(app, { recursive: true, force: true })
})

describe("sync", () => {
  test("writes the package's blocks and files, and keeps the app's own text", async () => {
    await staleApp()
    await sync(app)

    const agents = await read("AGENTS.md")
    expect(agents.startsWith("# An app\n\nIts own rules.\n\n")).toBe(true)
    expect(agents.endsWith("\n\nA trailing note.\n")).toBe(true)
    expect(agents).toContain(await kitBlock("AGENTS.md"))
    expect(agents).not.toContain("An old shared section.")
    expect(await read("CLAUDE.md")).toBe(`@AGENTS.md\n\n${await kitBlock("CLAUDE.md")}\n`)

    for (const path of ["scripts/pr-reviews.ts", "tests/toolchain.test.ts", ".githooks/pre-push"]) {
      expect(await read(path)).toBe(await readFile(join(KIT_ROOT, path), "utf8"))
    }
    expect((await stat(join(app, ".githooks/pre-push"))).mode & 0o111).not.toBe(0)
  })

  test("appends the app's extra permission entries to the package's, each once", async () => {
    await staleApp()
    await write(
      "app-kit.json",
      JSON.stringify({ permissions: { allow: ["Bash(make *)", "Bash(pnpm *)"] } }),
    )
    await sync(app)

    const kit = JSON.parse(await readFile(join(KIT_ROOT, ".claude/settings.json"), "utf8"))
    const synced = JSON.parse(await read(".claude/settings.json"))
    expect(synced.permissions.allow).toEqual([...kit.permissions.allow, "Bash(make *)"])
    expect(synced.permissions.ask).toEqual(kit.permissions.ask)
    expect(synced.permissions.deny).toEqual(kit.permissions.deny)
  })

  test("lays the settings out as the shared formatter does", () => {
    const value = {
      short: ["Bash(a *)", "Bash(b *)"],
      long: Array.from({ length: 12 }, (_, index) => `Bash(command-${index} *)`),
      empty: [],
    }
    const formatter = spawnSync(
      join(KIT_ROOT, "node_modules/.bin/vp"),
      ["fmt", "--stdin-filepath=settings.json"],
      { cwd: KIT_ROOT, input: JSON.stringify(value), encoding: "utf8" },
    )
    expect(formatter.status).toBe(0)
    expect(formattedJson(value)).toBe(formatter.stdout)
  })

  test("leaves nothing to report afterwards, and a second sync writes nothing", async () => {
    await staleApp()
    expect((await sync(app)).length).toBeGreaterThan(0)
    expect(await drift(app)).toEqual([])
    expect(await sync(app)).toEqual([])
  })
})

describe("check", () => {
  test("reports a missing file, an edited file and a hook that is not executable", async () => {
    await staleApp()
    await sync(app)
    await rm(join(app, "scripts/pr-reviews.ts"))
    await write("AGENTS.md", (await read("AGENTS.md")).replace("Never run", "Feel free to run"))
    await chmod(join(app, ".githooks/pre-push"), 0o644)

    expect(await drift(app)).toEqual([
      { path: "AGENTS.md", reason: "content" },
      { path: ".githooks/pre-push", reason: "mode" },
      { path: "scripts/pr-reviews.ts", reason: "missing" },
    ])
  })

  test("ignores edits outside the markers", async () => {
    await staleApp()
    await sync(app)
    await write("AGENTS.md", `${await read("AGENTS.md")}\n## Another rule of the app's own\n`)
    expect(await drift(app)).toEqual([])
  })
})

describe("refusals", () => {
  async function refusal(): Promise<string> {
    try {
      await sync(app)
    } catch (error) {
      if (error instanceof SyncRefusal) return error.message
      throw error
    }
    throw new Error("sync did not refuse")
  }

  test("an app without app-kit.json", async () => {
    await staleApp()
    await rm(join(app, "app-kit.json"))
    expect(await refusal()).toContain("app-kit.json is missing")
  })

  test("a file without the markers, before anything is written", async () => {
    await staleApp()
    await write("CLAUDE.md", "@AGENTS.md\n")
    expect(await refusal()).toContain("CLAUDE.md has no template:agent-workflow block")
    expect((await readdir(app)).sort()).toEqual(["AGENTS.md", "CLAUDE.md", "app-kit.json"])
  })

  test("a file with two blocks", async () => {
    await staleApp()
    await write("AGENTS.md", `${BLOCK}\n${BLOCK}\n`)
    expect(await refusal()).toContain("AGENTS.md has more than one")
  })
})

describe("app-kit.json", () => {
  test("takes the defaults from an empty object", () => {
    expect(parseConfig("{}")).toEqual({ permissions: { allow: [] } })
  })

  test.each([
    ["not JSON", "{", "is not valid JSON"],
    ["a list", "[]", "must be a JSON object"],
    ["an unknown key", '{"name": "x"}', 'unknown key "name"'],
    ["entries that are not strings", '{"permissions": {"allow": [1]}}', "list of strings"],
    ["an unknown permissions key", '{"permissions": {"deny": []}}', 'unknown key "deny"'],
    ["null permissions", '{"permissions": null}', '"permissions" must be a JSON object'],
    ["a null allow list", '{"permissions": {"allow": null}}', "list of strings"],
    ["ci without an app", '{"ci": {}}', '"ci".app must name the app'],
    ["an app name the image cannot take", '{"ci": {"app": "Bike Stack"}}', "lower case"],
    ["a trailing hyphen in the app name", '{"ci": {"app": "bikestack-"}}', "lower case"],
    ["an image flag that is not a boolean", '{"ci": {"app": "a", "image": "no"}}', "boolean"],
  ])("refuses %s", (_, text, message) => {
    expect(() => parseConfig(text)).toThrow(message)
  })
})

describe("replaceBlock", () => {
  test("refuses an end marker before the begin marker, naming the file", () => {
    const reversed = "<!-- template:agent-workflow end -->\n<!-- template:agent-workflow begin -->"
    expect(() => replaceBlock(reversed, BLOCK, "AGENTS.md")).toThrow(
      "AGENTS.md's template:agent-workflow end marker comes before its begin",
    )
  })
})

describe("ci.yml", () => {
  test("is written only when app-kit.json has ci values", async () => {
    await staleApp()
    await sync(app)
    expect(existsSync(join(app, ".github/workflows/ci.yml"))).toBe(false)

    const config = JSON.parse(await read("app-kit.json"))
    await write("app-kit.json", JSON.stringify({ ...config, ci: { app: "bikestack" } }))
    expect(await drift(app)).toEqual([{ path: ".github/workflows/ci.yml", reason: "missing" }])
  })

  test("calls the reusable workflow at the package's tag with inputs it declares", async () => {
    const { version } = JSON.parse(await readFile(join(KIT_ROOT, "package.json"), "utf8"))
    const caller = parseYaml(
      ciWorkflow(
        {
          app: "bikestack",
          timeZone: "Europe/Stockholm",
          smokeApiPath: "/api/status",
          smokeStopLog: "Stopped; database closed.",
        },
        version,
      ),
    ) as Caller

    expect(caller.jobs.ci.uses).toBe(`axelekwall/app-kit/.github/workflows/worker.yml@v${version}`)
    expect(caller.jobs.ci.permissions).toEqual({ contents: "read", packages: "write" })
    expect(caller.jobs.ci.with).toEqual({
      app: "bikestack",
      "time-zone": "Europe/Stockholm",
      "smoke-api-path": "/api/status",
      "smoke-stop-log": "Stopped; database closed.",
    })
    for (const input of Object.keys(caller.jobs.ci.with)) expect(INPUTS).toHaveProperty(input)
    for (const [input, spec] of Object.entries(INPUTS)) {
      if (spec.required) expect(caller.jobs.ci.with).toHaveProperty(input)
    }
  })

  test("grants packages: write even with the image jobs off", () => {
    // GitHub refuses to start a caller that grants less than a called job asks
    // for, even when that job is skipped.
    const caller = parseYaml(ciWorkflow({ app: "homeflow", image: false }, "0.1.0")) as Caller
    expect(caller.jobs.ci.permissions).toEqual({ contents: "read", packages: "write" })
    expect(caller.jobs.ci.with).toEqual({ app: "homeflow", image: false })
  })
})

describe("apps in subdirectories", () => {
  /** A repository holding `service/` and `admin/` beside other projects, never synced. */
  async function twoApps(admin: object, service: object) {
    await mkdir(join(app, ".git"))
    await write("AGENTS.md", `# A repository\n\n${BLOCK}\n`)
    await write("CLAUDE.md", `@AGENTS.md\n\n${BLOCK}\n`)
    await write("client/README.md", "Another project.\n")
    await write("admin/app-kit.json", JSON.stringify(admin))
    await write("service/app-kit.json", JSON.stringify(service))
  }

  test("put the shared files at the root, the managed tests in each app, and a workflow per app", async () => {
    await twoApps(
      { permissions: { allow: ["Bash(cf *)"] }, ci: { app: "admin" } },
      { permissions: { allow: ["Bash(pwsh *)"] }, ci: { app: "service", image: false } },
    )
    await sync(join(app, "admin"))

    expect(await read("AGENTS.md")).toContain(await kitBlock("AGENTS.md"))
    expect(await read(".githooks/pre-push")).toBe(
      await readFile(join(KIT_ROOT, ".githooks/pre-push"), "utf8"),
    )
    for (const directory of ["admin", "service"]) {
      expect(await read(`${directory}/tests/app-kit.test.ts`)).toBe(
        await readFile(join(KIT_ROOT, "tests/app-kit.test.ts"), "utf8"),
      )
    }
    expect(existsSync(join(app, "tests"))).toBe(false)
    expect(existsSync(join(app, ".github/workflows/ci.yml"))).toBe(false)

    const allow = JSON.parse(await read(".claude/settings.json")).permissions.allow
    expect(allow.slice(-2)).toEqual(["Bash(cf *)", "Bash(pwsh *)"])

    const admin = parseYaml(await read(".github/workflows/admin.yml")) as Caller & {
      name: string
      on: { push: { paths: string[] }; pull_request: { paths: string[] } }
    }
    expect(admin.name).toBe("admin")
    expect(admin.on.push.paths).toEqual([
      "admin/**",
      ".github/workflows/admin.yml",
      "AGENTS.md",
      "CLAUDE.md",
      ".claude/settings.json",
      ".githooks/pre-push",
      "scripts/pr-reviews.ts",
    ])
    expect(admin.on.pull_request.paths).toEqual(admin.on.push.paths)
    expect(admin.jobs.ci.with).toEqual({ app: "admin", "working-directory": "admin" })
    expect(await read(".github/workflows/service.yml")).toContain('working-directory: "service"')
  })

  test("check the whole repository from the root or from any app", async () => {
    await twoApps({ ci: { app: "admin" } }, {})
    await sync(join(app, "service"))
    for (const start of [app, join(app, "admin"), join(app, "service")]) {
      expect(await drift(start)).toEqual([])
    }
    await rm(join(app, "service/tests/toolchain.test.ts"))
    expect(await drift(join(app, "admin"))).toEqual([
      { path: "service/tests/toolchain.test.ts", reason: "missing" },
    ])
  })

  test("refuse two apps whose workflows would share a file", async () => {
    await twoApps({ ci: { app: "web" } }, { ci: { app: "web" } })
    await expect(sync(app)).rejects.toThrow(
      "admin/app-kit.json and service/app-kit.json both write .github/workflows/web.yml",
    )
  })

  test("find the root by its shared block outside a git checkout", async () => {
    await twoApps({}, {})
    await sync(app)
    await rm(join(app, ".git"), { recursive: true })
    expect(await drift(join(app, "service"))).toEqual([])
  })

  test("skip a nested repository", async () => {
    await twoApps({}, {})
    await write("vendor/lib/app-kit.json", "{}")
    await mkdir(join(app, "vendor/lib/.git"))
    await sync(app)
    expect(existsSync(join(app, "vendor/lib/tests"))).toBe(false)
  })

  test("refuse a directory name the workflow's paths filter cannot hold", async () => {
    await twoApps({}, {})
    await write('we"ird/app-kit.json', JSON.stringify({ ci: { app: "weird" } }))
    await expect(sync(app)).rejects.toThrow("may hold only letters, digits")
  })

  test("refuse to overwrite a workflow sync did not write", async () => {
    await twoApps({ ci: { app: "release" } }, {})
    await write(".github/workflows/release.yml", "name: release\n")
    await expect(sync(app)).rejects.toThrow(
      ".github/workflows/release.yml exists and is not managed",
    )
  })

  test("remove the workflow of an app that no longer has one", async () => {
    await twoApps({ ci: { app: "admin" } }, {})
    await sync(app)
    await write("admin/app-kit.json", "{}")
    expect(await drift(app)).toEqual([{ path: ".github/workflows/admin.yml", reason: "stale" }])
    await sync(app)
    expect(existsSync(join(app, ".github/workflows/admin.yml"))).toBe(false)
    expect(await drift(app)).toEqual([])
  })

  test("name the app's config in a refusal", async () => {
    await twoApps({ ci: {} }, {})
    await expect(sync(app)).rejects.toThrow('admin/app-kit.json: "ci".app must name the app')
  })
})

describe("the workflow's variables", () => {
  test("pass NAME=value lines to the reusable workflow", () => {
    const caller = parseYaml(
      ciWorkflow(
        { app: "wowget", variables: { WOWGET_DOMAIN: "${{ vars.WOWGET_DOMAIN }}" } },
        "0.2.0",
      ),
    ) as Caller
    expect(caller.jobs.ci.with).toEqual({
      app: "wowget",
      variables: "WOWGET_DOMAIN=${{ vars.WOWGET_DOMAIN }}\n",
    })
  })

  test.each([
    ["a name the shell cannot take", '{"A-B": "x"}', "is not an environment variable name"],
    ["a value on two lines", '{"A": "x\\ny"}', "must be a string on one line"],
    ["a value that is not a string", '{"A": 1}', "must be a string on one line"],
  ])("refuse %s", (_, variables, message) => {
    expect(() => parseConfig(`{"ci": {"app": "a", "variables": ${variables}}}`)).toThrow(message)
  })
})
