import mathsLinks from "../../../crates/rocky-core/tests/support/maths-links.json"
import { describe, expect, it } from "vitest"

import { parseMarkdownPreview } from "./markdown-parse.ts"

/** The display maths of a note, and whether what follows it is still read. */
function maths(text: string) {
  return parseMarkdownPreview(text)
    .filter(({ type }) => type === "math")
    .map(({ node }) => ("value" in node ? node.value : undefined))
}
function bold(text: string) {
  return parseMarkdownPreview(text).filter(({ type }) => type === "strong")
}

describe("display maths in a Markdown note", () => {
  it.each([
    ["alone on their lines", "$$\nx\ny\n$$", "x\ny"],
    [
      "with text on the opening line",
      "$$\\begin{a}\nx\n\\end{a}\n$$",
      "\\begin{a}\nx\n\\end{a}",
    ],
    ["with text on the closing line", "$$\nx\ny$$", "x\ny"],
    [
      "with text on both lines",
      "$$\\begin{a}\nx\n\\end{a}$$  ",
      "\\begin{a}\nx\n\\end{a}",
    ],
    ["on one line", "$$x + y$$", "x + y"],
    ["with lines that look like a list", "$$a\n- b\n+ c$$", "a\n- b\n+ c"],
    ["with an equals sign on its own line", "$$a\n=\nb$$", "a\n=\nb"],
    [
      "with a blank line inside",
      "$$\na\n\n\\text{for all these words}\n$$",
      "a\n\n\\text{for all these words}",
    ],
    [
      "with spaces like a fence after a blank line",
      "$$\na\n\n~~~\\to~~ b\n$$",
      "a\n\n~~~\\to~~ b",
    ],
    [
      "with inline maths in its text",
      "$$\n\\text{if $x$}\n$$",
      "\\text{if $x$}",
    ],
    ["with a tab before the closing one", "$$\na\n\t$$", "a\n\t"],
    ["in a quote", "> $$a\n> b$$", "a\nb"],
    ["in a quote, on their own lines", "> $$\n> a\n> $$", "a"],
    ["in a list", "- $$a\n  b$$", "a\nb"],
    ["under a list item", "1. one\n   $$\n   a\n   $$", "a"],
    ["right under a paragraph", "Text\n$$a$$", "a"],
  ])("is read %s", (_what, source, value) => {
    for (const eol of ["\n", "\r\n"]) {
      const text = `${source}\n\nafter **bold**\n`.replaceAll("\n", eol)
      expect(maths(text)).toEqual([value.replaceAll("\n", eol)])
      expect(bold(text)).toHaveLength(1)
    }
  })

  it.each([
    ["alone", "$$\n\nafter **bold**\n"],
    ["with text", "$$x\n\nafter **bold**\n"],
    ["with text right below", "$$x\nafter **bold**\n"],
    ["before other maths", "$$x\n\nafter **bold**\n\n$$\ny\n$$\n", "y"],
    [
      "alone before other maths",
      "$$\n\nThese are some words.\n\nafter **bold**\n\n$$\ny\n$$\n",
      "y",
    ],
    [
      "alone before a heading and maths",
      "$$\n\n## Title\n\nafter **bold**\n\n$$y$$\n",
      "y",
    ],
    ["in a quote", "> $$x\n> y\n\nafter **bold**\n\n$$\n"],
    ["in a list", "- $$\n  y\n\nafter **bold**\n\n$$\n"],
    ["before a list", "$$x\n- one **bold**\n- two\n"],
  ])(
    "that is not closed leaves the rest: %s",
    (_what, text, value?: string) => {
      expect(maths(text)).toEqual(value === undefined ? [] : [value])
      expect(bold(text)).toHaveLength(1)
    },
  )

  it.each([
    "See below.",
    "Here the value x_1 is the first one.",
    "- item",
    "1. item",
    "| a | b |\n|---|---|",
    "Word",
  ])(
    "does not pair one being typed with the next formula, over: %s",
    (line) => {
      expect(maths(`$$\n\n${line}\n\n$$\ny\n$$\n`)).toEqual(["y"])
    },
  )

  it.each(["$$abc$$", "$$x+y$$"])(
    "is not looked for in the wrong text, in a highlight or footnote after %s",
    (first) => {
      const count = (text: string, type: string) =>
        parseMarkdownPreview(`${first}\n\n${text}\n`).filter(
          (construct) => construct.type === type,
        ).length
      expect(count("==$$x+y$$==", "math")).toBe(1)
      expect(count("==$$x+y$$==", "inlineMath")).toBe(1)
      expect(count("word^[$$x+y$$]", "math")).toBe(1)
    },
  )

  it("keeps the list after one that is not closed", () => {
    const items = parseMarkdownPreview("$$x\n- one\n- two\n").filter(
      ({ type }) => type === "listItem",
    )
    expect(items).toHaveLength(2)
  })

  it("is not what a line that starts with inline maths is", () => {
    expect(maths("$x$\n\n$y$ and $z$\n")).toEqual([])
  })

  it("is left alone in code", () => {
    expect(maths("```\n$$x$$\n```\n")).toEqual([])
    expect(maths("    $$x$$\n")).toEqual([])
  })
})

describe("a formula right after HTML", () => {
  it.each(["<div>", "<div>\nx</div>", "a\n\n<br>", "<!-- x", "> <div>"])(
    "can be missing, with the note ending in HTML: %s",
    (text) => {
      const read = parseMarkdownPreview(text)
      expect(read.filter(({ type }) => type === "html")).toHaveLength(1)
    },
  )

  it("is not a line as indented as code", () => {
    for (const indent of ["    ", "\t"]) {
      const text = `<div>\n${indent}$$y$$\n</div>`
      const read = parseMarkdownPreview(text)
      expect(read.map(({ type, to }) => [type, to])).toEqual([
        ["html", text.length],
      ])
    }
  })

  it.each([
    ["a block", "<div>x</div>\n$$\ny\n$$", ["y"]],
    ["a block, on one line", "<div>x</div>\n$$y$$", ["y"]],
    ["a tag alone on its line", "<br>\n$$\ny\n$$", ["y"]],
    ["a comment", "<!-- x -->\n$$\ny\n$$", ["y"]],
    ["a block in a quote", "> <div>x</div>\n> $$\n> y\n> $$", ["y"]],
    ["a block in a list", "- <div>x</div>\n  $$\n  y\n  $$", ["y"]],
    ["two blocks", "<p>a</p>\n$$x$$\n<p>b</p>\n$$y$$", ["x", "y"]],
  ])("is read after %s", (_what, source, values) => {
    for (const eol of ["\n", "\r\n"]) {
      const text = `${source}\n\nafter **bold**\n`.replaceAll("\n", eol)
      expect(maths(text)).toEqual(values)
      expect(bold(text)).toHaveLength(1)
    }
  })

  it.each([
    ["that is not closed", "<div>x</div>\n$$\ny\n\nafter\n"],
    ["inside a comment", "<!--\n$$y$$\n-->\n"],
    ["inside a script", "<script>\n$$y$$\n</script>\n"],
    ["in a comment that its quote ends", "> <!-- a\n\n<!--\n$$y$$\n-->\n"],
  ])("is left alone %s", (_what, text) => {
    expect(maths(text)).toEqual([])
  })
})

const inline = (text: string) =>
  parseMarkdownPreview(text)
    .filter(({ type }) => type === "inlineMath")
    .map(({ from, to }) => text.slice(from, to))

describe("inline maths in a Markdown note", () => {
  it.each([
    ["$x$", ["$x$"]],
    ["$5x$", ["$5x$"]],
    ["$5$", ["$5$"]],
    ["$x$, then ($y$).", ["$x$", "$y$"]],
    ["$a b\nc$", ["$a b\nc$"]],
    ["$a\\$b$", ["$a\\$b$"]],
    ["**$x$** and ==$y$==", ["$x$", "$y$"]],
    ["a $$x + y$$ b", ["$$x + y$$"]],
    ["a $$ 5 $$ b", ["$$ 5 $$"]],
    ["It costs $5 and $x$ is a formula", ["$x$"]],
    ["It costs $5, then $$x$$", ["$$x$$"]],
  ])("is read in %j", (text, expected) => {
    expect(inline(text)).toEqual(expected)
  })

  it.each([
    "$5 and $6",
    "It is $5, or $6.",
    "from $5-$6",
    "US$5 and US$6",
    "$ x$",
    "$x $",
    "$x$5",
    "5$ and 6$",
    "\\$x$",
    "$x\\$",
    "$x",
    "$",
  ])("is not in %j", (text) => {
    expect(inline(text)).toEqual([])
  })
})

/** The vault core reads the same cases, for backlinks and renames. */
it.each(mathsLinks as [string, string[]][])(
  "the links beside maths in %j are the ones the vault core finds",
  (text, expected) => {
    const links = parseMarkdownPreview(text)
      .filter(({ type }) => type === "wikiLink")
      .map(({ node }) => ("value" in node ? node.value : undefined))
    expect(links).toEqual(expected)
  },
)
