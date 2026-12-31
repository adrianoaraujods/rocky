// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest"

import {
  changed,
  clearEdit,
  type Color,
  type Format,
  formatEdit,
} from "./marks.ts"
import { MATHS_NAMES } from "./typst.ts"
import { typstNotes } from "./test-engine.ts"
import { selected, shown } from "./test-notes.ts"

const notes = typstNotes()
afterAll(() => notes.dispose())

async function format(source: string, name: Format | "clear", color?: Color) {
  const { text, selection } = selected(source)
  const reading = await notes.read(text)
  const edit =
    name === "clear"
      ? clearEdit(reading, selection)
      : formatEdit(reading, selection, name, color)
  if (!edit) return undefined
  expect(await notes.errors(changed(text, edit.changes))).toEqual([])
  return shown(text, selection, edit)
}

describe("formats of a Typst note", () => {
  it.each<[Format, string, string]>([
    ["bold", "a ⟦b⟧ c", "a *⟦b⟧* c"],
    ["italic", "a ⟦b⟧ c", "a _⟦b⟧_ c"],
    ["strikethrough", "a ⟦b⟧ c", "a #strike[⟦b⟧] c"],
    ["highlight", "a ⟦b⟧ c", "a #highlight[⟦b⟧] c"],
    ["code", "a ⟦b⟧ c", "a `⟦b⟧` c"],
    ["code", "a ⟦b\\`c⟧ d", "a ``` ⟦b\\`c⟧ ``` d"],
    ["code", "#strike[a ⟦b⟧]", "#strike[a `⟦b⟧`]"],
    ["math", "#strike[a ⟦b⟧]", "#strike[a $⟦b⟧$]"],
    ["bold", "#box[#emph[⟦b⟧]]", "#box[#emph[*⟦b⟧*]]"],
    ["math", "a ⟦x^2 + alpha⟧ c", "a $⟦x^2 + alpha⟧$ c"],
    ["math", "a ⟦the end⟧ c", 'a $"⟦the end⟧"$ c'],
    ["math", 'a ⟦the "end"⟧ c', 'a $"⟦the \\"end\\"⟧"$ c'],
    ["math", "a ⟦x^⟧ c", 'a $"⟦x^⟧"$ c'],
    ["comment", "a ⟦b⟧ c", "a /* ⟦b⟧ */ c"],
    // Part of a word, and what would go on with the call.
    ["bold", "a⟦b⟧c", "a#strong[⟦b⟧]c"],
    ["italic", "a⟦b⟧(c)", "a#emph[⟦b⟧];(c)"],
    ["strikethrough", "⟦b⟧;", "#strike[⟦b⟧];;"],
    [
      "bold",
      "⟦see https://example.com/⟧",
      "#strong[⟦see https://example.com/⟧]",
    ],
    ["bold", "a ¦b", "a #strong[¦]b"],
    ["bold", "a ¦", "a *¦*"],
    ["highlight", "¦", "#highlight[¦]"],
    ["code", "a ¦", "a `¦`"],
    ["math", "a ¦", "a $¦$"],
    ["comment", "a ¦", "a /* ¦ */"],
    ["italic", "a *⟦b⟧* c", "a *_⟦b⟧_* c"],
    ["bold", '#link("x")[⟦a⟧]', '#link("x")[*⟦a⟧*]'],
  ])("%s goes on and off: %s", async (name, before, after) => {
    expect(await format(before, name)).toBe(after)
    expect(await format(after, name)).toBe(before)
  })

  it.each<[Format, string, string | undefined]>([
    ["bold", "⟦a *b* c⟧", "*⟦a b c⟧*"],
    ["bold", "_a ⟦b_ c⟧", "_a *⟦b*_ *c⟧*"],
    ["bold", "*a ⟦b⟧ c*", "*a* ⟦b⟧ *c*"],
    ["bold", "*a⟦b⟧c*", "a⟦b⟧c"],
    ["strikethrough", "#strike[a ⟦b⟧ c]", "#strike[a] ⟦b⟧ #strike[c]"],
    ["bold", "x #box[A⟦b] c⟧", "x *#box[A⟦b] c⟧*"],
    ["bold", "#let x = ⟦1⟧", undefined],
    ["bold", "a [b ⟦c] d⟧", undefined],
  ])("%s with formats around it: %s", async (name, before, after) => {
    expect(await format(before, name)).toBe(after)
  })

  it("formats each paragraph, item, heading and term on its own", async () => {
    const text = [
      "One",
      "",
      "- two",
      "  + three  ",
      "= Four <four>",
      "/ Five: six // note",
      "#set text(red)",
      "#block(width: 50%)[",
      "  Seven",
      "]",
      "```js",
      "code",
      "```",
      "$ x $",
      "Eight \\",
      "Nine",
    ].join("\n")
    for (const [name, open, close] of [
      ["bold", "*", "*"],
      ["strikethrough", "#strike[", "]"],
      ["comment", "/* ", " */"],
    ] as const) {
      const after = await format(`⟦${text}⟧`, name)
      expect(after?.replace(/[⟦⟧]/g, "")).toBe(
        text.replace(
          /One|two|three|Four|Five|six|Seven|Eight|Nine/g,
          (word) => open + word + close,
        ),
      )
      expect(await format(after ?? "", name)).toBe(`⟦${text}⟧`)
    }
  })

  it("replaces a colour with another", async () => {
    const red = "#highlight(fill: red.transparentize(60%))[⟦a⟧]"
    expect(await format("⟦a⟧", "highlight", "red")).toBe(red)
    expect(await format(red, "highlight", "blue")).toBe(
      red.replace("red", "blue"),
    )
    expect(await format(red, "highlight")).toBe("#highlight[⟦a⟧]")
    expect(await format(red, "highlight", "red")).toBe("⟦a⟧")
    expect(
      await format('#highlight(fill: rgb("#fee"))[⟦a⟧]', "highlight"),
    ).toBe("#highlight[⟦a⟧]")
  })

  it("clears every format", async () => {
    expect(
      await format(
        '⟦*_a_* `b` #highlight(fill: red)[c *d*] #strike[e] /* f */ $g$ $"h i"$⟧',
        "clear",
      ),
    ).toBe("⟦a b c d e f g h i⟧")
  })

  it("knows only names that compile", async () => {
    const names = [...MATHS_NAMES].join(" ")
    expect(await format(`⟦${names}⟧`, "math")).toBe(`$⟦${names}⟧$`)
  })
})
