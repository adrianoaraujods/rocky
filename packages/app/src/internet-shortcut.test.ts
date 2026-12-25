import { describe, expect, it } from "vitest"

import {
  parseInternetShortcut,
  serializeInternetShortcut,
} from "./internet-shortcut.ts"

const utf8 = new TextEncoder()

describe("Internet Shortcuts", () => {
  it("reads a BOM and case-insensitive keys, ignoring unrelated sections", () => {
    const bytes = utf8.encode(
      "\uFEFF[Other]\nURL=javascript:alert(1)\n[internetshortcut]\nurl=https://example.com/?a=b#top\nIconFile=file:///icon\n",
    )
    expect(parseInternetShortcut(bytes)).toBe("https://example.com/?a=b#top")
  })

  it("reads a Windows shortcut encoded as UTF-16 with a BOM", () => {
    const text = "\uFEFF[InternetShortcut]\r\nURL=https://example.com/\r\n"
    const bytes = Uint8Array.from(
      Array.from(text).flatMap((character) => [
        character.charCodeAt(0) & 255,
        character.charCodeAt(0) >> 8,
      ]),
    )
    expect(parseInternetShortcut(bytes)).toBe("https://example.com/")
  })

  it.each([
    "URL=https://example.com/",
    "[Other]\nURL=https://example.com/",
    "[InternetShortcut]\nURL=file:///etc/passwd",
    "[InternetShortcut]\nURL=javascript:alert(1)",
    "[InternetShortcut]\nURL=data:text/html,hi",
    "[InternetShortcut]\nURL=example.com",
    "[InternetShortcut]\nURL=https://example.com/\nURL=https://other.com/",
  ])("rejects %j", (text) => {
    expect(parseInternetShortcut(utf8.encode(text))).toBeUndefined()
  })

  it("writes a CRLF-delimited shortcut and rejects control characters", () => {
    expect(serializeInternetShortcut("http://example.com")).toBe(
      "[InternetShortcut]\r\nURL=http://example.com/\r\n",
    )
    expect(serializeInternetShortcut("https://example.com\n")).toBeUndefined()
  })
})
