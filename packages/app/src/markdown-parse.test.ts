import { describe, expect, it } from "vitest"

import {
  footnoteOf,
  parseMarkdownPreview,
  partParser,
} from "./markdown-parse.ts"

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

describe("highlights over several lines", () => {
  it("pairs each opening with the next closing, on one line or more", () => {
    expect(sources("==a\nb== c ==d==\n", "obsidianHighlight")).toEqual([
      "==a\nb==",
      "==d==",
    ])
    // One that starts on the next line is not the end of the first.
    expect(sources("==a\nb ==c== d\n", "obsidianHighlight")).toEqual(["==c=="])
    expect(sources("==a **b\r\nc** d==\r\n", "strong")).toEqual(["**b\r\nc**"])
    expect(sources("a == b\nand c == d\n", "obsidianHighlight")).toEqual([])
    expect(sources("==a\n\nb==\n", "obsidianHighlight")).toEqual([])
  })

  it("places what is inside one in a quote", () => {
    for (const eol of ["\n", "\r\n"]) {
      const text = `> > ==one${eol}> > two **three** [[Four]]${eol}> > *five*==${eol}`
      expect(sources(text, "obsidianHighlight")).toHaveLength(1)
      expect(sources(text, "strong")).toEqual(["**three**"])
      expect(sources(text, "wikiLink")).toEqual(["[[Four]]"])
      expect(sources(text, "emphasis")).toEqual(["*five*"])
    }
  })
})

describe("footnotes", () => {
  it("are numbered by where each is first named, with what defines them", () => {
    const text =
      "a[^z] b^[in *it*] c[^z] d[^none]\n\n[^z]: Zed\n    more\n[^free]: Free\n"
    const found = parseMarkdownPreview(text).flatMap(
      ({ node, from, to }): unknown[] =>
        node.type.toLowerCase().includes("footnote")
          ? [[text.slice(from, to).split("\n")[0], footnoteOf(node)]]
          : [],
    )
    const definitions = "[^z]: Zed\n    more\n\n[^free]: Free"
    const zed = { number: 1, source: "Zed\nmore", definitions }
    expect(found).toEqual([
      ["[^z]", zed],
      ["^[in *it*]", { number: 2, source: "in *it*", definitions }],
      ["[^z]", zed],
      ["[^z]: Zed", zed],
      ["[^free]: Free", undefined],
    ])
  })

  it("count those in tables, and leave out the marks of a quote", () => {
    const text =
      "| a[^t] |\n|-|\n| b |\n\nc[^q]\n\n[^t]: T\n\n> [^q]: One\n>     two\n"
    const reference = parseMarkdownPreview(text).find(
      ({ type }) => type === "footnoteReference",
    )
    expect(reference && footnoteOf(reference.node)).toEqual({
      number: 2,
      source: "One\ntwo",
      definitions: "[^t]: T\n\n[^q]: One\n    two",
    })
  })
})

it("reads a part of a note with the definitions of the rest", () => {
  const part = "[a][b] x[^n]"
  const found = partParser("[b]: One.md\n\n[^n]: N")(part)
  expect(found.map(({ type }) => type)).toContain("link")
  expect(found.map(({ type }) => type)).toContain("footnoteReference")
  expect(found.every(({ to }) => to <= part.length)).toBe(true)
})

it("finds escaped characters, outside code and maths", () => {
  expect(sources("\\*a\\* `\\*` $\\{$ \\n\n", "escape")).toEqual(["\\*", "\\*"])
})
