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

  it("is not looked for in the wrong text, in a highlight or footnote", () => {
    for (const first of ["$$abc$$", "$$x+y$$"])
      for (const text of ["==$$x+y$$==", "word^[$$x+y$$]"]) {
        const found = parseMarkdownPreview(`${first}\n\n${text}\n`)
        expect(found.filter(({ type }) => type === "math")).toHaveLength(1)
        if (text.startsWith("="))
          expect(
            found.filter(({ type }) => type === "inlineMath"),
          ).toHaveLength(1)
      }
  })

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
