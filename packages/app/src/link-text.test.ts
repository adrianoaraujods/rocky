import { describe, expect, it } from "vitest"

import { encodeMarkdownDestination, noteLinkText } from "./link-text.ts"

describe("noteLinkText (ADR-0031)", () => {
  it("writes a Typst link in a Typst note", () => {
    expect(
      noteLinkText({
        from: "Home.typ",
        target: "Ideas",
        fragment: "#intro",
        selection: "the ideas",
        name: "Ideas.typ",
      }),
    ).toBe('#link("Ideas#intro")[the ideas]')
  })

  it("writes a wikilink in a Markdown note by default, with the selection as its alias", () => {
    expect(
      noteLinkText({
        from: "Home.md",
        target: "Ideas",
        fragment: "",
        selection: "",
        name: "Ideas.md",
      }),
    ).toBe("[[Ideas]]")
    expect(
      noteLinkText({
        from: "Home.md",
        target: "Ideas",
        fragment: "#Big Plan",
        selection: "the plan",
        name: "Ideas.md",
      }),
    ).toBe("[[Ideas#Big Plan|the plan]]")
  })

  it("writes a Markdown link with the target's own extension when the setting asks for it", () => {
    expect(
      noteLinkText({
        from: "Home.md",
        syntax: "markdown",
        target: "Work/My Note.md",
        fragment: "#Big Plan",
        selection: "",
        name: "My Note.md",
      }),
    ).toBe("[My Note](Work/My%20Note.md#Big%20Plan)")
    expect(
      noteLinkText({
        from: "Home.md",
        syntax: "markdown",
        target: "Paper.typ",
        fragment: "",
        selection: "the paper",
        name: "Paper.typ",
      }),
    ).toBe("[the paper](Paper.typ)")
  })

  it("encodes only what would end or confuse a destination", () => {
    expect(encodeMarkdownDestination("a b(c).md#é 1")).toBe(
      "a%20b%28c%29.md#é%201",
    )
  })
})
