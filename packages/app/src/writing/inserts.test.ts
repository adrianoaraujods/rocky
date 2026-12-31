// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest"

import {
  type Block,
  blockEdit,
  externalLinkEdit,
  footnoteEdit,
  linkEdit,
  typstEmbed,
} from "./inserts.ts"
import { changed, type Edit, type Range, type Reading } from "./marks.ts"
import { readMarkdown } from "./markdown.ts"
import { typstNotes } from "./test-engine.ts"
import { selected, shown } from "./test-notes.ts"

const notes = typstNotes()
afterAll(() => notes.dispose())

type Make = (reading: Reading, selection: Range) => Edit | undefined

function markdown(source: string, make: Make) {
  const { text, selection } = selected(source)
  const edit = make(readMarkdown(text), selection)
  return edit && shown(text, selection, edit)
}
async function typst(source: string, make: Make) {
  const { text, selection } = selected(source)
  const edit = make(await notes.read(text), selection)
  if (!edit) return undefined
  // An empty target is there to be written.
  const after = changed(text, edit.changes).replace('link("")', 'link("a")')
  expect(await notes.errors(after)).toEqual([])
  return shown(text, selection, edit)
}
const block =
  (name: Block): Make =>
  (reading, selection) =>
    blockEdit(reading, selection, name)

const link: Make = (reading, at) => linkEdit(reading, at, "wikilink")

describe("links", () => {
  it.each([
    ["a ⟦b⟧ c", "a [[¦|b]] c", "a [b](¦) c"],
    ["a ¦", "a [[¦]]", "a [](¦)"],
    ["¦- a", "- [[¦]]a", "- [](¦)a"],
    ["⟦a|b⟧", "[a|b](¦)", "[a|b](¦)"],
    ["| ⟦a⟧ |\n|---|", "| [[¦\\|a]] |\n|---|", "| [a](¦) |\n|---|"],
  ])("has the form of the settings: %s", (before, wikilink, markdownLink) => {
    const to = (form: "wikilink" | "markdown") =>
      markdown(before, (reading, at) => linkEdit(reading, at, form))
    expect(to("wikilink")).toBe(wikilink)
    expect(to("markdown")).toBe(markdownLink)
  })

  it("leads to the web", () => {
    expect(markdown("⟦a⟧", externalLinkEdit)).toBe("[a](¦)")
    expect(markdown("¦", externalLinkEdit)).toBe("[¦]()")
    expect(markdown("⟦https://example.com⟧", externalLinkEdit)).toBe(
      "[¦](https://example.com)",
    )
    expect(markdown("⟦a\n\nb⟧", externalLinkEdit)).toBeUndefined()
  })

  it("is a call in a Typst note", async () => {
    expect(await typst("a ⟦b⟧(c)", link)).toBe('a #link("¦")[b];(c)')
    expect(await typst("a ¦", link)).toBe('a #link("¦")')
    expect(await typst("a ¦(b)", link)).toBe('a #link("¦");(b)')
  })
})

it("a footnote comes after the selection", async () => {
  expect(markdown("⟦a⟧ b", footnoteEdit)).toBe("a^[¦] b")
  expect(await typst("⟦a⟧ b", footnoteEdit)).toBe("a#footnote[¦] b")
})

describe("blocks", () => {
  it.each<[Block, string, string]>([
    ["code-block", "¦", "```\n¦\n```"],
    ["code-block", "a¦\nb", "a\n\n```\n¦\n```\n\nb"],
    ["code-block", "a\n⟦b\n```\nc\n```⟧", "a\n````\n⟦b\n```\nc\n```⟧\n````"],
    ["math-block", "a\n¦", "a\n\n$$\n¦\n$$"],
    ["math-block", "⟦x⟧", "$$\n⟦x⟧\n$$"],
    ["callout", "¦", "> [!note]\n> ¦"],
    ["callout", "⟦a\n\nb⟧\nc", "> [!note]\n> ⟦a\n> \n> b⟧\n\nc"],
    ["callout", "> ⟦a\n> b⟧", "> > [!note]\n> > ⟦a\n> > b⟧"],
    ["horizontal-line", "a¦", "a\n\n---\n¦"],
    ["horizontal-line", "a¦\nb", "a\n\n---\n¦\nb"],
    ["horizontal-line", "a¦\n\nb", "a\n\n---\n¦\nb"],
    ["horizontal-line", "⟦a⟧\n\nb", "⟦a⟧\n\n---\n\nb"],
    ["code-block", "> a¦", "> a\n> \n> ```\n> ¦\n> ```"],
    [
      "callout",
      "| a¦ |\n|---|\n| b |",
      "| a |\n|---|\n| b |\n\n> [!note]\n> ¦",
    ],
    ["code-block", "---\na: b\n---\n¦", "---\na: b\n---\n```\n¦\n```"],
  ])("%s in a Markdown note: %s", (name, before, after) => {
    expect(markdown(before, block(name))).toBe(after)
  })

  it.each<[Block, string, string | undefined]>([
    ["code-block", "a¦", "a\n\n```\n¦\n```"],
    ["math-block", "¦", "$ ¦ $"],
    ["math-block", "⟦the end⟧", '$ "⟦the end⟧" $'],
    ["horizontal-line", "a¦\n\nb", "a\n\n#line(length: 100%)\n¦\nb"],
    ["table", "a¦", "a\n\n#table(\n  columns: 2,\n  [¦], [],\n  [], [],\n)"],
    ["callout", "a¦", undefined],
  ])("%s in a Typst note: %s", async (name, before, after) => {
    expect(await typst(before, block(name))).toBe(after)
  })
})

it("a Typst note embeds pictures and notes", () => {
  expect(typstEmbed('A "b".png', "")).toBe('#image("/A \\"b\\".png")')
  expect(typstEmbed("Work/Ideas.typ", "\n")).toBe('#include "/Work/Ideas.typ"')
  expect(typstEmbed("Work/Ideas.typ", " ")).toBe('#include "/Work/Ideas.typ";')
})
