/**
 * The D1 HTTP API calls a data move needs: a query, the import (init, upload,
 * ingest, poll) and the data-only export (start, poll, download). Every answer
 * is checked; anything unexpected throws, so a move never reports success it
 * did not see.
 */

import { createHash } from "node:crypto"

export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4"

export interface D1ApiOptions {
  readonly accountId: string
  readonly databaseId: string
  readonly token: string
  /** The API's base URL; tests point it at a local server. */
  readonly base?: string
  /** Milliseconds between polls. */
  readonly pollInterval?: number
  /** Polls before giving up. */
  readonly maxPolls?: number
}

/** An API answer that is an error or not in the expected shape. */
export class D1ApiError extends Error {}

export class D1Api {
  readonly #options: D1ApiOptions
  readonly #url: string

  constructor(options: D1ApiOptions) {
    this.#options = options
    this.#url = `${options.base ?? CLOUDFLARE_API}/accounts/${encodeURIComponent(options.accountId)}/d1/database/${encodeURIComponent(options.databaseId)}`
  }

  /** The rows one statement returns. */
  async query(sql: string): Promise<Record<string, unknown>[]> {
    const result = await this.#post("query", { sql })
    const [answer] = Array.isArray(result) ? (result as unknown[]) : []
    const results = (answer as { results?: unknown; success?: unknown } | undefined)?.results
    if (
      (answer as { success?: unknown } | undefined)?.success !== true ||
      !Array.isArray(results)
    ) {
      throw new D1ApiError(`query answered in an unknown shape: ${JSON.stringify(result)}`)
    }
    return results as Record<string, unknown>[]
  }

  /** Imports `sql` and waits until D1 reports it applied, as Wrangler's `d1 execute --file` does. */
  async importSql(sql: string): Promise<void> {
    const etag = createHash("md5").update(sql).digest("hex")
    const init = await this.#post("import", { action: "init", etag })
    // D1 already holds an upload with this hash: init answers as a poll, and processing has begun.
    let state = init as PollState
    if (typeof (init as { upload_url?: unknown } | null)?.upload_url === "string") {
      const upload = await fetch(field(init, "upload_url"), { method: "PUT", body: sql })
      if (!upload.ok) throw new D1ApiError(`the upload answered ${upload.status}`)
      const uploaded = upload.headers.get("etag")?.replaceAll('"', "")
      if (uploaded !== etag) {
        throw new D1ApiError(`the upload's ETag ${String(uploaded)} is not the dump's ${etag}`)
      }
      const filename = field(init, "filename")
      state = (await this.#post("import", { action: "ingest", etag, filename })) as PollState
    }
    await this.#poll("import", state, (bookmark) => ({
      action: "poll",
      current_bookmark: bookmark,
    }))
  }

  /**
   * The rows of `tables` as D1's data-only SQL export. D1 refuses to export a
   * database that has virtual tables, even when they are not among `tables`.
   */
  async exportData(tables: readonly string[]): Promise<string> {
    if (tables.length === 0) throw new D1ApiError("an export names no tables")
    const body = { output_format: "polling", dump_options: { no_schema: true, tables } }
    const first = (await this.#post("export", body)) as PollState
    const done = await this.#poll("export", first, (bookmark) => ({
      ...body,
      current_bookmark: bookmark,
    }))
    const signedUrl = (done.result as { signed_url?: unknown } | undefined)?.signed_url
    if (typeof signedUrl !== "string") {
      throw new D1ApiError(`the export finished with no signed_url: ${JSON.stringify(done)}`)
    }
    const dump = await fetch(signedUrl)
    if (!dump.ok) throw new D1ApiError(`the export's download answered ${dump.status}`)
    return await dump.text()
  }

  /**
   * Polls until `status` is `complete`, as Wrangler does: `success: false` or
   * `status: "error"` fails, anything else polls again from its bookmark.
   */
  async #poll(
    path: string,
    first: PollState,
    next: (bookmark: string) => unknown,
  ): Promise<PollState> {
    let state = first
    for (let poll = 0; poll < (this.#options.maxPolls ?? 600); poll++) {
      if (state.success === false || state.status === "error") {
        const reason = state.error ?? state.errors ?? state
        throw new D1ApiError(`the ${path} failed: ${JSON.stringify(reason)}`)
      }
      if (state.status === "complete") return state
      if (typeof state.at_bookmark !== "string") {
        throw new D1ApiError(`the ${path} answered with no bookmark: ${JSON.stringify(state)}`)
      }
      await sleep(this.#options.pollInterval ?? 1000)
      state = (await this.#post(path, next(state.at_bookmark))) as PollState
    }
    throw new D1ApiError(`the ${path} did not finish in time; check the database before retrying`)
  }

  async #post(path: string, body: unknown): Promise<unknown> {
    const response = await fetch(`${this.#url}/${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.#options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    let parsed: { success?: unknown; result?: unknown; errors?: unknown }
    try {
      parsed = JSON.parse(text) as typeof parsed
    } catch {
      throw new D1ApiError(
        `${path} answered ${response.status} with no JSON: ${text.slice(0, 200)}`,
      )
    }
    if (!response.ok || parsed.success !== true) {
      throw new D1ApiError(
        `${path} answered ${response.status}: ${JSON.stringify(parsed.errors ?? parsed)}`,
      )
    }
    return parsed.result
  }
}

/** An import or export's polling answer, inside the API's `result`. */
interface PollState {
  readonly success?: unknown
  readonly status?: unknown
  readonly at_bookmark?: unknown
  readonly error?: unknown
  readonly errors?: unknown
  /** The export's `{ filename, signed_url }` once complete. */
  readonly result?: unknown
}

function field(result: unknown, name: string): string {
  const value = (result as Record<string, unknown> | null)?.[name]
  if (typeof value !== "string") {
    throw new D1ApiError(`the answer has no ${name}: ${JSON.stringify(result)}`)
  }
  return value
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}
