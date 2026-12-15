import { parseWikiLink } from "remark-obsidian-md/syntax"
import { describe, expect, it } from "vitest"

// Rocky's vault core reads wikilinks with its own scanner (the index runs
// natively and in wasm, where remark cannot), and the editor reads them with
// `remark-obsidian-md` (ADR-0031). Both must agree on the link target. These
// cases are the ones in `crates/rocky-core/tests/markdown_notes.rs`: the raw
// target (note path and `#fragment`, before any `|alias`) is what the vault
// resolves.
describe("wikilinks: remark-obsidian-md and the vault core read the same target", () => {
  it.each([
    ["Ideas", "Ideas"],
    ["Ideas#Big Plan", "Ideas#Big Plan"],
    ["Ideas|the ideas", "Ideas"],
    ["Ideas#^abc123", "Ideas#^abc123"],
    ["Paper.typ", "Paper.typ"],
    ["Ideas\\|the ideas", "Ideas"],
    ["#Here", "#Here"],
    ["Ideas#Big Plan|text", "Ideas#Big Plan"],
  ])("[[%s]] targets %s", (inner, target) => {
    expect(parseWikiLink(inner)?.rawTarget).toBe(target)
  })

  it("splits a block reference from a heading", () => {
    expect(parseWikiLink("Ideas#^abc123")?.subpath).toEqual({
      kind: "blockId",
      value: "abc123",
    })
    expect(parseWikiLink("Ideas#Big Plan")?.subpath).toEqual({
      kind: "heading",
      value: "Big Plan",
    })
  })
})
