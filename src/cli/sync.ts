/**
 * `app-kit sync` and `app-kit check`: the shared agent workflow, written into an
 * app from the installed package.
 *
 * The package's own files are the source (D3). Between the
 * `template:agent-workflow` markers in `AGENTS.md` and `CLAUDE.md` the
 * repository holds the package's block; outside them, its own text. Each
 * managed file is the package's file at the same path, except
 * `.claude/settings.json`, which also takes the apps' extra permission entries,
 * and each app's workflow, generated from its `app-kit.json`.
 *
 * An app is a directory with an `app-kit.json`: the repository root, or a
 * subdirectory beside other projects, and a repository may hold several. The
 * agent workflow is the repository's, so the blocks, the hook, the settings,
 * the review script and the workflows sit at its root; the managed tests sit
 * in each app, which runs them. Sync and check work on the whole repository,
 * from any directory in it.
 *
 * Anything that cannot be synced safely is refused before a file is written,
 * with the file named.
 */

import { existsSync, readFileSync } from "node:fs"
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

const PACKAGE_NAME = "@axelekwall/app-kit"

/** The nearest directory above `from` holding app-kit's own `package.json`. */
function packageRoot(from: string): string {
  for (let directory = from; ; directory = dirname(directory)) {
    const manifest = join(directory, "package.json")
    if (existsSync(manifest)) {
      const { name } = JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }
      if (name === PACKAGE_NAME) return directory
    }
    if (dirname(directory) === directory) {
      throw new Error(`No ${PACKAGE_NAME} package.json above ${from}.`)
    }
  }
}

/** The package root, found from this file whether it runs as source or built. */
export const KIT_ROOT: string = packageRoot(import.meta.dirname)

export const CONFIG_FILE = "app-kit.json"

const BLOCK_FILES = ["AGENTS.md", "CLAUDE.md"] as const

/** Copied byte for byte from the package to the repository root. */
const ROOT_FILES = [".githooks/pre-push", "scripts/pr-reviews.ts"] as const

/** Copied byte for byte from the package into each app. */
const APP_FILES = [
  "tests/agents-commands.test.ts",
  "tests/app-kit.test.ts",
  "tests/toolchain.test.ts",
] as const

/** Directories never searched for apps. */
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set(["node_modules", "dist"])

const EXECUTABLE_FILES: ReadonlySet<string> = new Set([".githooks/pre-push"])

const SETTINGS_FILE = ".claude/settings.json"

const WORKFLOWS = ".github/workflows"

/** The first line of every generated workflow, which is how sync knows a workflow is its own. */
const MANAGED = "# Managed by app-kit: `app-kit sync` writes this file from app-kit.json, and a"

const KIT_REPOSITORY = "axelekwall/app-kit"

const CI_REUSABLE = ".github/workflows/worker.yml"

const BEGIN = /<!--\s*template:agent-workflow begin[\s\S]*?-->/g
const BEGIN_MARKER = /<!--\s*template:agent-workflow begin/
const END = /<!--\s*template:agent-workflow end\s*-->/g

/** A reason not to sync, naming the file at fault. Not a crash. */
export class SyncRefusal extends Error {
  override readonly name = "SyncRefusal"
}

export interface Config {
  readonly permissions: { readonly allow: readonly string[] }
  /** The inputs of the reusable workflow. Without them, the app's workflow is not managed. */
  readonly ci?: CiConfig
}

export interface CiConfig {
  readonly app: string
  readonly deploy?: boolean
  readonly image?: boolean
  readonly timeZone?: string
  /** Extra environment for the workflow's jobs, such as `${{ vars.X }}` expressions. */
  readonly variables?: Readonly<Record<string, string>>
  readonly smokeApiPath?: string
  readonly smokeStopLog?: string
}

/** An app in the repository: its directory relative to the root (`.` for the root) and config. */
export interface App {
  readonly directory: string
  readonly config: Config
}

/** One file as the sync would write it. */
export interface Planned {
  readonly path: string
  readonly content: string
  readonly executable: boolean
}

/** A file whose content or mode differs from what the sync would write. */
export interface Drift {
  readonly path: string
  /** `stale`: a workflow sync wrote for an app that no longer has one; sync removes it. */
  readonly reason: "missing" | "content" | "mode" | "stale"
}

/** `value` as an object holding only `known` keys, or a refusal naming `where`. */
function object(value: unknown, where: string, known: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SyncRefusal(`${where} must be a JSON object.`)
  }
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) {
      throw new SyncRefusal(
        `${where} has an unknown key "${key}". Known keys: ${known.join(", ")}.`,
      )
    }
  }
  return value as Record<string, unknown>
}

function optional<T>(value: unknown, type: "string" | "boolean", where: string): T | undefined {
  if (value === undefined) return undefined
  if (typeof value !== type) throw new SyncRefusal(`${where} must be a ${type}.`)
  return value as T
}

/** `text`, the contents of the `app-kit.json` at `file`, as a config. */
export function parseConfig(text: string, file: string = CONFIG_FILE): Config {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    throw new SyncRefusal(`${file} is not valid JSON: ${(error as Error).message}`)
  }
  const root = object(raw, file, ["permissions", "ci"])

  // An absent key takes its default; an explicit null is refused like any other wrong type.
  const given = root.permissions === undefined ? {} : root.permissions
  const permissions = object(given, `${file}: "permissions"`, ["allow"])
  const allow = permissions.allow === undefined ? [] : permissions.allow
  if (!Array.isArray(allow) || !allow.every((entry) => typeof entry === "string")) {
    throw new SyncRefusal(`${file}: "permissions.allow" must be a list of strings.`)
  }
  if (root.ci === undefined) return { permissions: { allow } }

  const where = `${file}: "ci"`
  const ci = object(root.ci, where, [
    "app",
    "deploy",
    "image",
    "timeZone",
    "variables",
    "smokeApiPath",
    "smokeStopLog",
  ])
  const app = optional<string>(ci.app, "string", `${where}.app`)
  if (app === undefined || !/^[a-z0-9]+(?:-+[a-z0-9]+)*$/.test(app)) {
    throw new SyncRefusal(
      `${where}.app must name the app in lower case (letters and digits, with hyphens between them): it names the binary, the image and the container.`,
    )
  }
  const values: Record<string, unknown> = { app }
  for (const [key, type] of [
    ["deploy", "boolean"],
    ["image", "boolean"],
    ["timeZone", "string"],
    ["smokeApiPath", "string"],
    ["smokeStopLog", "string"],
  ] as const) {
    const value = optional(ci[key], type, `${where}.${key}`)
    if (value !== undefined) values[key] = value
  }
  if (ci.variables !== undefined) {
    const variables = object(ci.variables, `${where}.variables`, Object.keys(ci.variables ?? {}))
    for (const [name, value] of Object.entries(variables)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new SyncRefusal(`${where}.variables: "${name}" is not an environment variable name.`)
      }
      if (typeof value !== "string" || /[\r\n]/.test(value)) {
        throw new SyncRefusal(`${where}.variables.${name} must be a string on one line.`)
      }
    }
    values.variables = variables
  }
  return { permissions: { allow }, ci: values as unknown as CiConfig }
}

/** The span of the one marked block in `text`, or a refusal naming `path`. */
function blockSpan(text: string, path: string): { start: number; end: number } {
  const begins = [...text.matchAll(BEGIN)]
  const ends = [...text.matchAll(END)]
  if (begins.length === 0 || ends.length === 0) {
    throw new SyncRefusal(
      `${path} has no template:agent-workflow block. Add the begin and end markers around the shared section, as app-kit's own ${path} has them.`,
    )
  }
  if (begins.length > 1 || ends.length > 1) {
    throw new SyncRefusal(`${path} has more than one template:agent-workflow begin or end marker.`)
  }
  const [begin] = begins
  const [end] = ends
  if (begin === undefined || end === undefined || end.index < begin.index) {
    throw new SyncRefusal(`${path}'s template:agent-workflow end marker comes before its begin.`)
  }
  return { start: begin.index, end: end.index + end[0].length }
}

/** `appText` with its marked block replaced by the one in `kitText`. */
export function replaceBlock(appText: string, kitText: string, path: string): string {
  const kit = blockSpan(kitText, `app-kit's ${path}`)
  const app = blockSpan(appText, path)
  return appText.slice(0, app.start) + kitText.slice(kit.start, kit.end) + appText.slice(app.end)
}

/** The shared formatter's `printWidth`. */
const LINE_WIDTH = 100

/**
 * `value` as JSON laid out the way the shared formatter (Oxfmt) lays it out, so a
 * synced file passes the app's own check: two-space indents, and a list of
 * strings on one line when it fits, since Oxfmt collapses those. Lists of
 * anything else stay expanded, which matches only because the settings hold none.
 */
export function formattedJson(value: unknown): string {
  const text = JSON.stringify(value, null, 2)
  const list = /^( *)("(?:[^"\\]|\\.)*": )?\[\n((?: *"(?:[^"\\]|\\.)*",?\n)+) *\](,?)$/gm
  return `${text.replace(list, (whole, indent: string, key = "", items: string, comma: string) => {
    const joined = items
      .split("\n")
      .filter((item) => item !== "")
      .map((item) => item.trim())
      .join(" ")
    const line = `${indent}${key}[${joined}]${comma}`
    return line.length <= LINE_WIDTH ? line : whole
  })}\n`
}

/**
 * The package's settings with the apps' extra allow entries appended, each once.
 * The package's ask and deny rules are kept as they are: Claude Code evaluates
 * deny, then ask, then allow, so an app entry cannot reopen what they close.
 */
export function settings(kitText: string, ...configs: readonly Config[]): string {
  const base = JSON.parse(kitText) as { permissions: { allow: string[] } }
  const extra = configs.flatMap((config) => config.permissions.allow)
  const allow = [...new Set([...base.permissions.allow, ...extra])]
  return formattedJson({ ...base, permissions: { ...base.permissions, allow } })
}

/** Where an app's workflow goes: `ci.yml` for the root app, `<app>.yml` for one in a directory. */
export function workflowPath(directory: string, ci: CiConfig): string {
  return `${WORKFLOWS}/${directory === "." ? "ci" : ci.app}.yml`
}

/**
 * An app's workflow: app-kit's reusable workflow at the package's own tag, with
 * the inputs `app-kit.json` sets. Inputs it leaves out take the workflow's
 * defaults. An app in a directory gets its own workflow, run only for changes
 * under that directory, and the reusable workflow runs there.
 */
export function ciWorkflow(ci: CiConfig, version: string, directory: string = "."): string {
  const own = workflowPath(directory, ci)
  // The shared root files too, so a change to them alone is still checked.
  const watched = [`${directory}/**`, own, ...BLOCK_FILES, SETTINGS_FILE, ...ROOT_FILES]
  const paths = directory === "." ? [] : watched.map((path) => `      - "${path}"`)
  const trigger = (event: string, extra: readonly string[]) =>
    paths.length === 0
      ? [`  ${event}:`, ...extra]
      : [`  ${event}:`, ...extra, "    paths:", ...paths]
  const inputs: [string, string | boolean | undefined][] = [
    ["app", ci.app],
    ["working-directory", directory === "." ? undefined : directory],
    ["deploy", ci.deploy],
    ["image", ci.image],
    ["time-zone", ci.timeZone],
    ["smoke-api-path", ci.smokeApiPath],
    ["smoke-stop-log", ci.smokeStopLog],
  ]
  const variables = Object.entries(ci.variables ?? {})
  return [
    MANAGED,
    "# test fails when it drifts. The jobs are app-kit's reusable workflow, at the",
    "# same tag as the package; change them in the app-kit repository.",
    `name: ${directory === "." ? "ci" : ci.app}`,
    "",
    "on:",
    ...trigger("push", ["    branches: [main]"]),
    ...trigger("pull_request", []),
    "",
    "# A newer push to a pull request supersedes its in-flight run. Runs on main are",
    "# never cancelled, so every merge gets its deploy.",
    "concurrency:",
    "  group: ${{ github.workflow }}-${{ github.ref }}",
    "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
    "",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    "  ci:",
    `    uses: ${KIT_REPOSITORY}/${CI_REUSABLE}@v${version}`,
    "    # GitHub refuses to start a caller that grants less than a called job asks",
    "    # for, on pull requests too and even when the job is skipped, so this grant",
    "    # covers publish's packages: write whether or not the image jobs run.",
    "    permissions:",
    "      contents: read",
    "      packages: write",
    "    # CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID reach the deploy steps by name.",
    "    secrets: inherit",
    "    with:",
    ...inputs
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `      ${name}: ${JSON.stringify(value)}`),
    ...(variables.length === 0
      ? []
      : ["      variables: |", ...variables.map(([name, value]) => `        ${name}=${value}`)]),
    "",
  ].join("\n")
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

async function isExecutable(path: string): Promise<boolean> {
  return ((await stat(path)).mode & 0o111) !== 0
}

/**
 * The repository holding `start`: the nearest directory above it with a `.git`.
 * Outside a git checkout (an archive, a build context), the highest directory
 * above it whose `AGENTS.md` holds the shared block, or `start` itself.
 */
export function repositoryRoot(start: string): string {
  let marked = start
  for (let directory = start; ; directory = dirname(directory)) {
    if (existsSync(join(directory, ".git"))) return directory
    const agents = join(directory, "AGENTS.md")
    if (existsSync(agents) && BEGIN_MARKER.test(readFileSync(agents, "utf8"))) marked = directory
    if (dirname(directory) === directory) return marked
  }
}

/** The directories under `root` holding an `app-kit.json`, as relative paths, sorted. */
async function appDirectories(root: string, directory: string = "."): Promise<string[]> {
  const entries = await readdir(join(root, directory), { withFileTypes: true })
  const found: string[] = []
  if (entries.some((entry) => entry.isFile() && entry.name === CONFIG_FILE)) found.push(directory)
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue
    const child = directory === "." ? entry.name : `${directory}/${entry.name}`
    // A nested repository is another project, with its own sync.
    if (existsSync(join(root, child, ".git"))) continue
    found.push(...(await appDirectories(root, child)))
  }
  return found.sort()
}

/** `path` inside the app at `directory`, relative to the repository root. */
function inApp(directory: string, path: string): string {
  return directory === "." ? path : `${directory}/${path}`
}

/** Every app in the repository holding `start`, with its config. */
export async function apps(start: string): Promise<App[]> {
  const root = repositoryRoot(start)
  const found: App[] = []
  for (const directory of await appDirectories(root)) {
    const file = inApp(directory, CONFIG_FILE)
    // The directory goes into the workflow's paths filter, where quotes or glob characters
    // would break the YAML or change what it matches.
    if (directory !== "." && !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(directory)) {
      throw new SyncRefusal(
        `${file}: the app's directory may hold only letters, digits, ".", "_", "-" and "/".`,
      )
    }
    const text = await readFile(join(root, file), "utf8")
    found.push({ directory, config: parseConfig(text, file) })
  }
  return found
}

/**
 * Every managed file as the sync would write it into the repository holding
 * `start`, with paths relative to its root.
 */
export async function plan(start: string, kit: string = KIT_ROOT): Promise<Planned[]> {
  const root = repositoryRoot(start)
  const found = await apps(start)
  if (found.length === 0) {
    throw new SyncRefusal(
      `${CONFIG_FILE} is missing. Create it with {} in the app's directory to take the defaults; it holds the values that differ per app.`,
    )
  }

  const planned: Planned[] = []
  for (const path of BLOCK_FILES) {
    const appText = await readText(join(root, path))
    if (appText === null) throw new SyncRefusal(`${path} is missing at the repository root.`)
    const kitText = await readFile(join(kit, path), "utf8")
    planned.push({ path, content: replaceBlock(appText, kitText, path), executable: false })
  }
  for (const path of ROOT_FILES) {
    const content = await readFile(join(kit, path), "utf8")
    planned.push({ path, content, executable: EXECUTABLE_FILES.has(path) })
  }
  const kitSettings = await readFile(join(kit, SETTINGS_FILE), "utf8")
  const configs = found.map((app) => app.config)
  planned.push({
    path: SETTINGS_FILE,
    content: settings(kitSettings, ...configs),
    executable: false,
  })

  const { version } = JSON.parse(await readFile(join(kit, "package.json"), "utf8")) as {
    version: string
  }
  const workflows = new Map<string, string>()
  for (const { directory, config } of found) {
    for (const path of APP_FILES) {
      const content = await readFile(join(kit, path), "utf8")
      planned.push({ path: inApp(directory, path), content, executable: false })
    }
    if (config.ci === undefined) continue
    const path = workflowPath(directory, config.ci)
    const other = workflows.get(path)
    if (other !== undefined) {
      throw new SyncRefusal(
        `${inApp(other, CONFIG_FILE)} and ${inApp(directory, CONFIG_FILE)} both write ${path}: give their ci.app different names.`,
      )
    }
    workflows.set(path, directory)
    const current = await readText(join(root, path))
    if (current !== null && !current.startsWith(MANAGED)) {
      throw new SyncRefusal(
        `${path} exists and is not managed by app-kit. Remove or rename it, or give ${inApp(directory, CONFIG_FILE)}'s ci.app another name.`,
      )
    }
    const content = ciWorkflow(config.ci, version, directory)
    planned.push({ path, content, executable: false })
  }
  return planned
}

/** Generated workflows under `root` that `planned` no longer writes. */
async function staleWorkflows(root: string, planned: readonly Planned[]): Promise<Drift[]> {
  let names: string[]
  try {
    names = await readdir(join(root, WORKFLOWS))
  } catch {
    return []
  }
  const stale: Drift[] = []
  for (const name of names.filter((candidate) => candidate.endsWith(".yml")).sort()) {
    const path = `${WORKFLOWS}/${name}`
    if (planned.some((file) => file.path === path)) continue
    const text = await readFile(join(root, path), "utf8")
    if (text.startsWith(MANAGED)) {
      stale.push({ path, reason: "stale" })
    }
  }
  return stale
}

async function compare(root: string, planned: readonly Planned[]): Promise<Drift[]> {
  const found: Drift[] = []
  for (const file of planned) {
    const target = join(root, file.path)
    const current = await readText(target)
    if (current === null) found.push({ path: file.path, reason: "missing" })
    else if (current !== file.content) found.push({ path: file.path, reason: "content" })
    else if (file.executable && !(await isExecutable(target))) {
      found.push({ path: file.path, reason: "mode" })
    }
  }
  return [...found, ...(await staleWorkflows(root, planned))]
}

/**
 * What `sync` would change in the repository holding `start`, with paths
 * relative to its root. Empty when it is in step.
 */
export async function drift(start: string, kit: string = KIT_ROOT): Promise<Drift[]> {
  return compare(repositoryRoot(start), await plan(start, kit))
}

/** Writes what drifted. Returns what it changed. */
export async function sync(start: string, kit: string = KIT_ROOT): Promise<Drift[]> {
  const root = repositoryRoot(start)
  const planned = await plan(start, kit)
  const changed = await compare(root, planned)
  for (const { path, reason } of changed) {
    if (reason === "stale") {
      await rm(join(root, path))
      continue
    }
    const file = planned.find((candidate) => candidate.path === path)
    if (file === undefined) continue
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, file.content)
    if (file.executable) await chmod(target, 0o755)
  }
  return changed
}
