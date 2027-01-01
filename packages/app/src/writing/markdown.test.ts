import { describe, expect, it } from "vitest"

import { clearEdit, type Color, type Format, formatEdit } from "./marks.ts"
import { readMarkdown } from "./markdown.ts"
import { selected, shown } from "./test-notes.ts"

function format(source: string, name: Format | "clear", color?: Color) {
  const { text, selection } = selected(source)
  const reading = readMarkdown(text)
  const edit =
    name === "clear"
      ? clearEdit(reading, selection)
      : formatEdit(reading, selection, name, color)
  if (!edit) return undefined
  return shown(text, selection, edit)
}

describe("formats of a Markdown note", () => {
  it.each<[Format, string, string]>([
    ["bold", "a ⟦b⟧ c", "a **⟦b⟧** c"],
    ["italic", "a ⟦b⟧ c", "a *⟦b⟧* c"],
    ["strikethrough", "a ⟦b⟧ c", "a ~~⟦b⟧~~ c"],
    ["highlight", "a ⟦b⟧ c", "a ==⟦b⟧== c"],
    ["code", "a ⟦b⟧ c", "a `⟦b⟧` c"],
    ["code", "a ⟦b`c⟧ d", "a ``⟦b`c⟧`` d"],
    ["math", "a ⟦x^2⟧ c", "a $⟦x^2⟧$ c"],
    ["comment", "a ⟦b⟧ c", "a %%⟦b⟧%% c"],
    ["bold", "a ¦b", "a **¦**b"],
    ["code", "¦", "`¦`"],
    ["italic", "**¦**", "***¦***"],
    ["bold", "*¦*", "***¦***"],
    ["bold", "a *⟦b⟧* c", "a ***⟦b⟧*** c"],
    ["bold", "[⟦a⟧](b)", "[**⟦a⟧**](b)"],
    ["bold", "a `x⟦y⟧z` c", "a **`x⟦y⟧z`** c"],
    ["bold", "| a ⟦b⟧ | c |\n|--|--|", "| a **⟦b⟧** | c |\n|--|--|"],
  ])("%s goes on and off: %s", (name, before, after) => {
    expect(format(before, name)).toBe(after)
    expect(format(after, name)).toBe(before)
  })

  it.each<[Format, string, string]>([
    ["bold", "⟦a **b** c⟧", "**⟦a b c⟧**"],
    ["bold", "a ⟦b **c⟧ d**", "a **⟦b c⟧ d**"],
    ["bold", "*a ⟦b* c⟧", "*a **⟦b*** **c⟧**"],
    ["bold", "**a ⟦b⟧ c**", "**a** ⟦b⟧ **c**"],
    ["bold", "**a *b ⟦c⟧***", "a *b ⟦c⟧*"],
    ["bold", "⟦**a**⟧", "⟦a⟧"],
    ["bold", "⟦**a** **b**⟧", "⟦a b⟧"],
    ["bold", "__¦a__", "¦a"],
    ["bold", "⟦[a](b) c⟧", "**⟦[a](b) c⟧**"],
    ["bold", "x [[A⟦b]] c⟧", "x **[[A⟦b]] c⟧**"],
  ])("%s with formats around it: %s", (name, before, after) => {
    expect(format(before, name)).toBe(after)
  })

  it("formats each paragraph, item, heading and cell on its own", () => {
    const text = [
      "One",
      "",
      "- two",
      "  1. [ ] three  ",
      "",
      "# Four #",
      "",
      "> [!note] five",
      "> six",
      "",
      "| a | b |",
      "|---|---|",
      "| c |  |",
      "",
      "```js",
      "code",
      "```",
      "",
      "---",
      "Seven ^id",
      "",
      "Eight",
      "=====",
    ].join("\n")
    const all = `⟦${text}⟧`
    const after = format(all, "bold")
    expect(after?.replace(/[⟦⟧]/g, "")).toBe(
      text.replace(
        /One|two|three|Four|five|six|\b[abc]\b|Seven|Eight/g,
        "**$&**",
      ),
    )
    expect(format(after ?? "", "bold")).toBe(all)
  })

  it("leaves the properties alone", () => {
    expect(format("⟦---\na: b\n---\nc⟧", "italic")).toBe(
      "⟦---\na: b\n---\n*c⟧*",
    )
  })

  it("writes a colour as Obsidian does, and replaces the one there", () => {
    expect(format("⟦a⟧", "highlight", "red")).toBe("==🔴⟦a⟧==")
    expect(format("==🔴⟦a⟧==", "highlight", "blue")).toBe("==🔵⟦a⟧==")
    expect(format("==🔴a ⟦b⟧==", "highlight")).toBe("==a ⟦b⟧==")
    expect(format("==🟥⟦a⟧==", "highlight", "red")).toBe("⟦a⟧")
    expect(format("==🔴¦==", "highlight", "red")).toBe("¦")
  })

  it("does not write what would not be read as the format", () => {
    expect(format("a⟦(b)⟧c", "bold")).toBeUndefined()
    expect(format("⟦5⟧6", "math")).toBeUndefined()
    expect(format("```\n⟦a⟧\n```", "bold")).toBeUndefined()
    expect(format("```\na¦\n```", "bold")).toBeUndefined()
  })

  it("clears every format", () => {
    expect(format("⟦***a*** `b` ==🔴c **d**== ~~e~~ %%f%% $g$⟧", "clear")).toBe(
      "⟦a b c d e f g⟧",
    )
    expect(format("***a ⟦b⟧***", "clear")).toBe("***a*** ⟦b⟧")
  })
})
