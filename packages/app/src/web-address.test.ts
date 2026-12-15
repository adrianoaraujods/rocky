import { describe, expect, it } from "vitest"

import { isWebUrl, webAddress } from "./web-address.ts"

describe("isWebUrl", () => {
  it("accepts http and https addresses only", () => {
    expect(isWebUrl("https://example.com/a?b=1#c")).toBe(true)
    expect(isWebUrl("http://localhost:8080/")).toBe(true)
    expect(isWebUrl("file:///etc/passwd")).toBe(false)
    expect(isWebUrl("javascript:alert(1)")).toBe(false)
    expect(isWebUrl("mailto:a@b.c")).toBe(false)
    expect(isWebUrl("Ideas")).toBe(false)
    expect(isWebUrl("")).toBe(false)
  })
})

describe("webAddress", () => {
  it("keeps a complete address as the URL parser writes it", () => {
    expect(webAddress("https://example.com")).toBe("https://example.com/")
    expect(webAddress("  http://example.com/x y ")).toBe(
      "http://example.com/x%20y",
    )
  })

  it("gives a bare host or path https", () => {
    expect(webAddress("example.com")).toBe("https://example.com/")
    expect(webAddress("docs.example.com/guide")).toBe(
      "https://docs.example.com/guide",
    )
    expect(webAddress("localhost:3000")).toBe("https://localhost:3000/")
  })

  it("refuses what is not a web address", () => {
    expect(webAddress("")).toBeUndefined()
    expect(webAddress("   ")).toBeUndefined()
    expect(webAddress("file:///etc/passwd")).toBeUndefined()
    expect(webAddress("javascript:alert(1)")).toBeUndefined()
    expect(webAddress("two words")).toBeUndefined()
    expect(webAddress("notanaddress")).toBeUndefined()
  })
})
