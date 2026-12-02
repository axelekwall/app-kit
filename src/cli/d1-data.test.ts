import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test"

import { applyMigrations, readMigrations } from "../sqlite/node/migrations.ts"
import { D1Api, D1ApiError } from "./d1-api.ts"
import { credentialsFrom, D1DataRefusal, parseD1Data, pullData, pushData } from "./d1-data.ts"
import { dumpRows, literal, parseDump } from "./dump.ts"

const MIGRATIONS = readMigrations(join(import.meta.dirname, "../../tests/fixtures/migrations"))
const TOKEN = "test-token"

let directory: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "app-kit-d1-data-"))
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

/** A file with the fixture schema, and the rows `sql` inserts. */
function migratedFile(name: string, sql = ""): string {
  const path = join(directory, name)
  const file = new DatabaseSync(path)
  applyMigrations(file, MIGRATIONS)
  file.exec(sql)
  file.close()
  return path
}

const ROWS = `
  INSERT INTO list VALUES ('l1', 'it''s one', NULL), ('l2', 'two', 'a note');
  INSERT INTO item VALUES ('i1', 'l1'), ('i2', 'l1'), ('i3', 'l2');
`

function rowsOf(path: string): unknown {
  const file = new DatabaseSync(path, { readOnly: true })
  try {
    return {
      list: file.prepare("SELECT * FROM list ORDER BY id").all(),
      item: file.prepare("SELECT * FROM item ORDER BY id").all(),
    }
  } finally {
    file.close()
  }
}

/**
 * A stand-in for the D1 HTTP API, backed by a local file: the query, import
 * and export endpoints, the upload and the download, as Cloudflare's docs and
 * the remote check describe them. It is not D1; it holds the client to the
 * protocol.
 */
class FakeD1 {
  readonly server: Server
  base = ""
  uploaded = ""
  imports = 0
  /** Whether init finds the upload already there. */
  cached = false
  exportedTables: string[] = []

  readonly path: string

  constructor(path: string) {
    this.path = path
    this.server = createServer((request, response) => {
      let body = ""
      request.on("data", (chunk: Buffer) => (body += chunk.toString()))
      request.on("end", () => {
        const send = (status: number, value: unknown, headers: Record<string, string> = {}) => {
          response.writeHead(status, { "content-type": "application/json", ...headers })
          response.end(typeof value === "string" ? value : JSON.stringify(value))
        }
        const url = request.url ?? ""
        if (url === "/upload" && request.method === "PUT") {
          this.uploaded = body
          send(200, "", { etag: `"${createHash("md5").update(body).digest("hex")}"` })
          return
        }
        if (url === "/download") {
          send(200, this.#export(), { "content-type": "application/sql" })
          return
        }
        if (request.headers.authorization !== `Bearer ${TOKEN}`) {
          send(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] })
          return
        }
        const input = JSON.parse(body) as Record<string, string>
        const ok = (result: unknown) => send(200, { success: true, errors: [], result })
        if (url.endsWith("/query")) {
          const file = new DatabaseSync(this.path)
          try {
            ok([{ results: file.prepare(input.sql ?? "").all(), success: true, meta: {} }])
          } finally {
            file.close()
          }
        } else if (url.endsWith("/import")) {
          if (input.action === "init" && this.cached) {
            // D1 already holds this upload, and answers as a poll.
            this.#ingest(this.uploaded, send)
            ok({ success: true, status: "active", at_bookmark: "b1", type: "import" })
          } else if (input.action === "init") {
            ok({ upload_url: `${this.base}/upload`, filename: "f.sql" })
          } else if (input.action === "ingest") {
            if (!this.#ingest(this.uploaded, send)) return
            ok({ success: true, status: "active", at_bookmark: "b1", type: "import" })
          } else {
            ok({
              success: true,
              status: "complete",
              at_bookmark: "b2",
              type: "import",
              result: { num_queries: 1, final_bookmark: "b2", meta: {} },
            })
          }
        } else if (url.endsWith("/export")) {
          this.exportedTables = (
            input as unknown as { dump_options: { tables: string[] } }
          ).dump_options.tables
          if (input.current_bookmark === undefined) {
            ok({ success: true, status: "active", at_bookmark: "e1", type: "export" })
          } else {
            // The documented shape: the download is in the poll answer's own result.
            ok({
              success: true,
              status: "complete",
              at_bookmark: "e2",
              type: "export",
              result: { filename: "d.sql", signed_url: `${this.base}/download` },
            })
          }
        } else send(404, { success: false })
      })
    })
  }

  /** Runs an upload in one transaction, so the dump's deferred foreign keys hold until its end. */
  #ingest(sql: string, send: (status: number, value: unknown) => void): boolean {
    const file = new DatabaseSync(this.path)
    try {
      file.exec(`BEGIN; ${sql}; COMMIT;`)
      this.imports++
      return true
    } catch (error) {
      send(400, { success: false, errors: [{ message: String(error) }] })
      return false
    } finally {
      file.close()
    }
  }

  /** Rows in the shape of D1's data-only export, its bookkeeping included. */
  #export(): string {
    const file = new DatabaseSync(this.path, { readOnly: true })
    try {
      const lines = ["PRAGMA defer_foreign_keys=TRUE;", "DELETE FROM sqlite_sequence;"]
      const tables = file
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map((row) => String(row.name))
      for (const table of tables) {
        for (const row of file.prepare(`SELECT * FROM "${table}"`).all()) {
          const values = Object.values(row).map((value) => literal(value ?? null))
          lines.push(`INSERT INTO "${table}" VALUES(${values.join(",")});`)
        }
      }
      return lines.join("\n")
    } finally {
      file.close()
    }
  }

  async start(): Promise<D1Api> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve))
    const address = this.server.address()
    this.base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`
    return new D1Api({
      accountId: "account",
      databaseId: "database",
      token: TOKEN,
      base: this.base,
      pollInterval: 1,
    })
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()))
  }
}

describe("d1-data", () => {
  let fake: FakeD1 | undefined
  afterEach(async () => {
    await fake?.stop()
    fake = undefined
  })

  test("push copies every row into an empty D1 database and checks the counts", async () => {
    const source = migratedFile("app.sqlite", ROWS)
    fake = new FakeD1(migratedFile("d1.sqlite"))
    const moved = await pushData(source, await fake.start())
    expect([...moved]).toEqual([
      ["item", 3],
      ["list", 2],
    ])
    expect(rowsOf(fake.path)).toEqual(rowsOf(source))
  })

  test("push goes on when D1 already holds the upload", async () => {
    const source = migratedFile("app.sqlite", ROWS)
    fake = new FakeD1(migratedFile("d1.sqlite"))
    const api = await fake.start()
    const file = new DatabaseSync(source, { readOnly: true })
    fake.uploaded = dumpRows(file)
    file.close()
    fake.cached = true
    await pushData(source, api)
    expect(rowsOf(fake.path)).toEqual(rowsOf(source))
  })

  test("push refuses a D1 database that has rows, and imports nothing", async () => {
    const source = migratedFile("app.sqlite", ROWS)
    fake = new FakeD1(migratedFile("d1.sqlite", "INSERT INTO list VALUES ('x', 'x', NULL);"))
    await expect(pushData(source, await fake.start())).rejects.toThrow(
      "the D1 database already has rows (list 1)",
    )
    expect(fake.imports).toBe(0)
  })

  test("pull copies D1's rows into an empty file, without its bookkeeping", async () => {
    fake = new FakeD1(migratedFile("d1.sqlite", ROWS))
    const target = migratedFile("app.sqlite")
    const moved = await pullData(target, await fake.start())
    expect(moved.get("item")).toBe(3)
    expect(fake.exportedTables).toEqual(["item", "list"])
    expect(rowsOf(target)).toEqual(rowsOf(fake.path))
    const file = new DatabaseSync(target, { readOnly: true })
    expect(file.prepare("SELECT count(*) AS n FROM d1_migrations").get()?.n).toBe(2)
    file.close()
  })

  test("pull refuses a schema with virtual tables, which D1 cannot export", async () => {
    fake = new FakeD1(migratedFile("d1.sqlite", ROWS))
    const target = migratedFile("app.sqlite", "CREATE VIRTUAL TABLE search USING fts5(body);")
    await expect(pullData(target, await fake.start())).rejects.toThrow(
      "D1 cannot export a database with virtual tables (search)",
    )
  })

  test("pull writes nothing when the rows break a reference", async () => {
    fake = new FakeD1(migratedFile("d1.sqlite", ROWS))
    const target = migratedFile("app.sqlite")
    const api = await fake.start()
    // D1 holds an item whose list is gone, as a migration with deferred keys can leave it.
    const file = new DatabaseSync(fake.path)
    file.exec("PRAGMA foreign_keys = OFF; DELETE FROM list WHERE id = 'l2';")
    file.close()
    await expect(pullData(target, api)).rejects.toThrow("the rows break 1 reference(s)")
    expect(rowsOf(target)).toEqual({ list: [], item: [] })
  })

  test("push refuses INSERT triggers and over-large rows before writing anything", async () => {
    fake = new FakeD1(migratedFile("d1.sqlite"))
    const api = await fake.start()
    const triggered = migratedFile(
      "triggered.sqlite",
      `${ROWS} CREATE TRIGGER log AFTER INSERT ON item BEGIN SELECT 1; END;`,
    )
    await expect(pushData(triggered, api)).rejects.toThrow("INSERT triggers would write rows")
    const large = migratedFile(
      "large.sqlite",
      `INSERT INTO list VALUES ('l', '${"x".repeat(100_001)}', NULL);`,
    )
    await expect(pushData(large, api)).rejects.toThrow("over D1's 100 KB limit")
    expect(fake.imports).toBe(0)
  })

  test("pull keeps INSERT triggers from writing twice, and restores them", async () => {
    fake = new FakeD1(migratedFile("d1.sqlite", ROWS))
    const counter = `
      CREATE TABLE tally (n integer NOT NULL);
      CREATE TRIGGER count_items AFTER INSERT ON item BEGIN INSERT INTO tally VALUES (1); END;
    `
    const d1 = new DatabaseSync(fake.path)
    d1.exec(counter)
    d1.exec("INSERT INTO tally VALUES (1), (1), (1)")
    d1.close()
    const target = migratedFile("app.sqlite", counter)
    const moved = await pullData(target, await fake.start())
    expect(moved.get("tally")).toBe(3)
    const file = new DatabaseSync(target, { readOnly: true })
    expect(file.prepare("SELECT count(*) AS n FROM tally").get()?.n).toBe(3)
    expect(file.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()).toEqual([
      { name: "count_items" },
    ])
    file.close()
  })

  test("refuses an API error with its message", async () => {
    fake = new FakeD1(migratedFile("d1.sqlite"))
    await fake.start()
    const api = new D1Api({ accountId: "a", databaseId: "d", token: "wrong", base: fake.base })
    await expect(pushData(migratedFile("app.sqlite", ROWS), api)).rejects.toThrow(D1ApiError)
  })
})

describe("the dump", () => {
  test("reads back every value as it was, storage class included", () => {
    const file = new DatabaseSync(":memory:")
    file.exec(`
      CREATE TABLE v (i integer, r real, t text, b blob, n, g integer GENERATED ALWAYS AS (i + 1));
      INSERT INTO v (i, r, t, b, n) VALUES
        (9007199254740993, 1.0, 'it''s', x'00ff', NULL),
        (-1, -0.0, CAST(x'610062' AS TEXT), x'', 2.5),
        (0, 1.5e-300, '', NULL, 'x');
    `)
    const dump = dumpRows(file)
    expect(dump).not.toContain('"g"')
    const copy = new DatabaseSync(":memory:")
    copy.exec(
      "CREATE TABLE v (i integer, r real, t text, b blob, n, g integer GENERATED ALWAYS AS (i + 1));",
    )
    copy.exec(dump)
    const read = (database: DatabaseSync) => {
      const select = database.prepare(
        "SELECT i, typeof(i), r, typeof(r), t, b, typeof(b), n, typeof(n), g FROM v ORDER BY rowid",
      )
      select.setReadBigInts(true)
      return select.all()
    }
    expect(read(copy)).toEqual(read(file))
  })

  test("dumps a table without rowid, and keeps AUTOINCREMENT's counter", () => {
    const file = new DatabaseSync(":memory:")
    file.exec(`
      CREATE TABLE k (a text, b text, PRIMARY KEY (b, a)) WITHOUT ROWID;
      INSERT INTO k VALUES ('2', 'x'), ('1', 'x');
      CREATE TABLE s (id integer PRIMARY KEY AUTOINCREMENT, v text);
      INSERT INTO s (v) VALUES ('a'), ('b'), ('c');
      DELETE FROM s WHERE id = 3;
    `)
    const copy = new DatabaseSync(":memory:")
    copy.exec(`
      CREATE TABLE k (a text, b text, PRIMARY KEY (b, a)) WITHOUT ROWID;
      CREATE TABLE s (id integer PRIMARY KEY AUTOINCREMENT, v text);
    `)
    const { inserts, sequences } = parseDump(dumpRows(file))
    for (const statement of [...inserts, ...sequences]) copy.exec(statement)
    expect(copy.prepare("SELECT a FROM k ORDER BY a").all()).toEqual([{ a: "1" }, { a: "2" }])
    copy.exec("INSERT INTO s (v) VALUES ('d')")
    expect(copy.prepare("SELECT max(id) AS id FROM s").get()?.id).toBe(4)
  })

  test("keeps an AUTOINCREMENT counter beyond 2^53 exact", () => {
    const schema = "CREATE TABLE s (id integer PRIMARY KEY AUTOINCREMENT, v text);"
    const file = new DatabaseSync(":memory:")
    file.exec(`${schema} INSERT INTO s VALUES (9007199254740993, 'a');`)
    const copy = new DatabaseSync(":memory:")
    copy.exec(schema)
    const { inserts, sequences } = parseDump(dumpRows(file))
    for (const statement of [...inserts, ...sequences]) copy.exec(statement)
    const seq = copy.prepare("SELECT seq FROM sqlite_sequence WHERE name = 's'")
    seq.setReadBigInts(true)
    expect(seq.get()?.seq).toBe(9007199254740993n)
  })

  test("counts the rows of a multi-row INSERT", () => {
    expect(parseDump("INSERT INTO t VALUES ('a', '(x)'), ('b', 2);").rows).toEqual(
      new Map([["t", 2]]),
    )
  })

  test("leaves bookkeeping out, and refuses schema", () => {
    expect(
      parseDump(
        "PRAGMA defer_foreign_keys=TRUE;\nINSERT INTO d1_migrations VALUES(1,'x',0);\nINSERT INTO main.\"list\" VALUES('a','b',NULL);",
      ),
    ).toEqual({
      inserts: ["INSERT INTO main.\"list\" VALUES('a','b',NULL)"],
      sequences: [],
      rows: new Map([["list", 1]]),
    })
    expect(() => parseDump("CREATE TABLE x (y);")).toThrow("statement 1 is not an INSERT")
  })
})

describe("the command's arguments", () => {
  test("reads push and pull, and the credentials from the environment", () => {
    expect(parseD1Data(["push", "app.sqlite", "db"])).toEqual({
      direction: "push",
      file: "app.sqlite",
      databaseId: "db",
    })
    expect(parseD1Data(["pull", "db", "app.sqlite"])).toEqual({
      direction: "pull",
      file: "app.sqlite",
      databaseId: "db",
    })
    expect(parseD1Data(["copy"])).toBe("say push or pull")
    expect(() => credentialsFrom({ CLOUDFLARE_API_TOKEN: "t" })).toThrow(D1DataRefusal)
  })
})
