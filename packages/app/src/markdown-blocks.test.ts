/** Which links of a Markdown note's blocks live preview shows. */
import blockLinks from "../../../crates/rocky-core/tests/support/block-links.json"
import { describe, expect, it } from "vitest"

import { parseMarkdownPreview } from "./markdown-parse.ts"

function targets(text: string) {
  return parseMarkdownPreview(text)
    .flatMap(({ from, node }) => {
      if (node.type === "wikiLink") return { from, target: node.value }
      return node.type === "link" ? { from, target: node.url } : []
    })
    .toSorted((a, b) => a.from - b.from)
    .map(({ target }) => target)
}

describe("links in the blocks of a note", () => {
  /** The vault core reads the same cases, for backlinks and renames. */
  it.each(blockLinks as [string, string[]][])(
    "in %j are the ones the vault core finds",
    (text, expected) => {
      expect(targets(text)).toEqual(expected)
      expect(targets(text.replaceAll("\n", "\r\n"))).toEqual(expected)
    },
  )
})

describe("comments", () => {
  const comments = (text: string) =>
    parseMarkdownPreview(text)
      .filter(({ type }) => type === "obsidianComment")
      .map(({ from, to }) => text.slice(from, to))

  it("end where they close, at the start of a line too", () => {
    expect(comments("%%a%% b %%c%%\n%%d%% e")).toEqual([
      "%%a%%",
      "%%c%%",
      "%%d%%",
    ])
  })

  it("over several lines hide blocks of any kind, and nothing after them", () => {
    const text = "%%\n```\n%% **b**\n\n%%\n<div>\n\n%%\n# c"
    expect(comments(text)).toEqual(["%%\n```\n%%", "%%\n<div>\n\n%%"])
    const types = parseMarkdownPreview(text).map(({ type }) => type)
    expect(types).toContain("strong")
    expect(types).toContain("heading")
    expect(types).not.toContain("html")
    expect(types).not.toContain("code")
  })
})
