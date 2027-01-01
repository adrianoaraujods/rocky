// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest"

import { changed, type Reading } from "./marks.ts"
import { readMarkdown } from "./markdown.ts"
import { type Paragraph, paragraphEdit, paragraphOf } from "./paragraphs.ts"
import { typstNotes } from "./test-engine.ts"
import { selected, shown } from "./test-notes.ts"

const notes = typstNotes()
afterAll(() => notes.dispose())

function turn(source: string, kind: Paragraph, reading: Reading) {
  const { text, selection } = selected(source)
  const edit = paragraphEdit(reading, selection, kind)
  return edit && shown(text, selection, edit)
}
const markdown = (source: string, kind: Paragraph) =>
  turn(source, kind, readMarkdown(selected(source).text))
async function typst(source: string, kind: Paragraph) {
  const { text, selection } = selected(source)
  const reading = await notes.read(text)
  const edit = paragraphEdit(reading, selection, kind)
  const after = edit ? changed(text, edit.changes) : text
  expect(await notes.errors(after)).toEqual([])
  return turn(source, kind, reading)
}

function kindIn(source: string) {
  const { text, selection } = selected(source)
  return paragraphOf(readMarkdown(text), selection)
}

describe("the paragraphs of a Markdown note", () => {
  it.each<[Paragraph, string, string]>([
    ["bullet-list", "a¦b", "- a¦b"],
    ["bullet-list", "¦", "- ¦"],
    ["numbered-list", "⟦a\n\nb\nc⟧", "1. ⟦a\n\n2. b\n3. c⟧"],
    ["numbered-list", "3. x\n¦a", "3. x\n4. ¦a"],
    ["task-list", "- a¦", "- [ ] a¦"],
    ["bullet-list", "- [x] a¦", "- a¦"],
    ["heading-2", "# a¦", "## a¦"],
    ["heading-1", "- a¦", "# a¦"],
    ["body", "### a¦", "a¦"],
    ["body", "a¦\n===\nb", "a¦\nb"],
    ["quote", "⟦a\n\nb⟧", "> ⟦a\n>\n> b⟧"],
    ["body", "⟦> a\n>\n> b⟧", "⟦a\n\nb⟧"],
    ["bullet-list", "> a¦", "- a¦"],
    ["numbered-list", "> - a¦", "> 1. a¦"],
    ["quote", "> - a¦", "> a¦"],
    // The lines around keep what they are.
    ["body", "- a\n- b¦\n- c", "- a\n\nb¦\n- c"],
    ["quote", "a\nb¦\nc", "a\n> b¦\n\nc"],
    ["bullet-list", "> [!note] N\n> a¦", "> [!note] N\n> - a¦"],
    // What is in an item stays in it.
    ["numbered-list", "- a¦\n  - b\n\n  c\n- d", "1. a¦\n   - b\n\n   c\n- d"],
    [
      "numbered-list",
      "⟦- a\n  - b\n  - c\n- d⟧",
      "1. ⟦a\n   1. b\n   2. c\n2. d⟧",
    ],
    // Code, tables and properties are no paragraphs.
    [
      "bullet-list",
      "⟦---\nx: 1\n---\na\n\n```\nb\n```\n\n| c |\n|---|\n\nd⟧",
      "⟦---\nx: 1\n---\n- a\n\n```\nb\n```\n\n| c |\n|---|\n\n- d⟧",
    ],
  ])("%s: %s", (kind, before, after) => {
    expect(markdown(before, kind)).toBe(after)
  })

  it("does nothing to code", () => {
    expect(markdown("```\na¦\n```", "quote")).toBeUndefined()
  })

  it("tells the kind of the selection", () => {
    expect(kindIn("⟦- a\n- b⟧")).toBe("bullet-list")
    expect(kindIn("⟦- a\n1. b⟧")).toBeUndefined()
    expect(kindIn("⟦- a\n⟧b")).toBe("bullet-list")
    expect(kindIn("* [ ] a¦")).toBe("task-list")
    expect(kindIn("a¦\n---")).toBe("heading-2")
    expect(kindIn("> a¦")).toBe("quote")
    expect(kindIn("a¦")).toBe("body")
  })
})

describe("the paragraphs of a Typst note", () => {
  it.each<[Paragraph, string, string | undefined]>([
    ["bullet-list", "a¦b", "- a¦b"],
    ["numbered-list", "⟦- a\n  - b⟧", "+ ⟦a\n  + b⟧"],
    ["heading-3", "= a¦", "=== a¦"],
    ["body", "1. a¦", "a¦"],
    ["quote", "a¦", "#quote(block: true)[a¦]"],
    ["quote", "¦", "#quote(block: true)[¦]"],
    ["quote", "⟦- a\n\nb // c⟧", "#quote(block: true)[⟦a\n\nb // c⟧\n]"],
    ["body", "#quote(block: true)[a¦]", "a¦"],
    ["bullet-list", "#quote(block: true)[⟦a\nb⟧]", "- ⟦a\n- b⟧"],
    ["quote", "#quote(block: true)[- a¦]", "#quote(block: true)[a¦]"],
    ["bullet-list", "⟦#set text(red)\na⟧", "⟦#set text(red)\n- a⟧"],
    ["quote", "#box[a¦\nb]", undefined],
  ])("%s: %s", async (kind, before, after) => {
    expect(await typst(before, kind)).toBe(after)
  })
})
