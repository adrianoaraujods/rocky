import { describe, expect, it } from "vitest"

import { parseMarkdownPreview } from "./markdown-parse.ts"

/** The source of each construct of `type`. */
function sources(text: string, type: string) {
  return parseMarkdownPreview(text)
    .filter((construct) => construct.type === type)
    .map(({ from, to }) => text.slice(from, to))
}

describe("the constructs of a Markdown note", () => {
  it("places what follows the frontmatter, with either line break", () => {
    for (const eol of ["\n", "\r\n"]) {
      const text = ["---", "a: 1", "---", "", "---", "", "```js", "x", "```"]
        .join(eol)
        .concat(eol)
      expect(sources(text, "thematicBreak")).toEqual(["---"])
      expect(sources(text, "code")).toEqual([["```js", "x", "```"].join(eol)])
    }
  })

  it("leaves out what is inside a comment of several blocks", () => {
    const text = "%%\n\n$x$ **a**\n\n```\nb\n```\n%% after\n\n**c**\n"
    expect(sources(text, "strong")).toEqual(["**c**"])
    expect(sources(text, "inlineMath")).toEqual([])
    expect(sources(text, "code")).toEqual([])
    expect(sources(text, "obsidianComment")).toHaveLength(1)
  })

  it("finds the block ids and the links that name a definition", () => {
    const text = "Text ^here\n\n[a][b] and [b]\n\n[b]: One.md\n[b]: Two.md\n"
    expect(sources(text, "blockId")).toEqual(["^here"])
    const links = parseMarkdownPreview(text).filter((c) => c.type === "link")
    expect(links.map(({ node }) => "url" in node && node.url)).toEqual([
      "One.md",
      "One.md",
    ])
  })
})
