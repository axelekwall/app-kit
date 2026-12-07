declare namespace Cloudflare {
  interface Env {
    DB: D1Database
    MIGRATED: D1Database
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[]
    NODE_BOOKKEEPING: import("../fixtures/bookkeeping.ts").Bookkeeping
  }
}
