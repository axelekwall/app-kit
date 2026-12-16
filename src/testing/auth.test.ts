import { describe, expect, test } from "vite-plus/test"

import { authRequest } from "./auth.ts"

const PUBLIC = new URL("https://app.example.test")

describe("authRequest", () => {
  test("sends the public URL's host", () => {
    expect(authRequest(PUBLIC, "/").headers.get("host")).toBe("app.example.test")
  })

  test("sends one host, the caller's, whatever case the caller writes it in", () => {
    for (const name of ["host", "Host", "HOST"]) {
      const request = authRequest(PUBLIC, "/", { headers: { [name]: "other.example.test" } })
      expect(request.headers.get("host")).toBe("other.example.test")
    }
  })
})
