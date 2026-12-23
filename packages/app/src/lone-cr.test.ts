import { history, redo, undo } from "@codemirror/commands"
import { EditorState, type TransactionSpec } from "@codemirror/state"
import { describe, expect, it } from "vitest"

import {
  keepLoneCrs,
  resetLoneCrs,
  savedText,
  withLineFeeds,
} from "./lone-cr.ts"

function open(text: string) {
  const editor = {
    state: EditorState.create({
      doc: withLineFeeds(text),
      extensions: [
        EditorState.lineSeparator.of("\n"),
        history(),
        keepLoneCrs(text),
      ],
    }),
    dispatch(...specs: TransactionSpec[]) {
      editor.state = editor.state.update(...specs).state
    },
  }
  return editor
}

describe("lone carriage returns", () => {
  it("break lines in the editor and are saved as they were", () => {
    for (const text of ["# T\n\r## 1\rOne.\r\r## 2\r\n\r\r\nx\r", "a\nb", ""]) {
      const view = open(text)
      expect(savedText(view.state)).toBe(text)
      expect(view.state.doc.length).toBe(text.length)
    }
    expect(open("# T\n\r## 1\rOne.").state.doc.lines).toBe(4)
  })

  it("stay through edits, undo and redo, except where they were deleted", () => {
    const view = open("one\rtwo\rthree\r")
    view.dispatch({ changes: { from: 0, insert: "0\n" } })
    expect(savedText(view.state)).toBe("0\none\rtwo\rthree\r")
    // From the end of "one" to the end of "two".
    view.dispatch({ changes: { from: 5, to: 9 } })
    expect(savedText(view.state)).toBe("0\none\rthree\r")
    undo(view)
    expect(savedText(view.state)).toMatch(/^(0\n)?one\rtwo\rthree\r$/)
    redo(view)
    undo(view)
    undo(view)
    expect(savedText(view.state)).toBe("one\rtwo\rthree\r")
  })

  it("never join a line break typed after them", () => {
    const view = open("one\rtwo")
    view.dispatch({ changes: { from: 4, insert: "\n" } })
    expect(view.state.doc.lines).toBe(3)
    expect(open(savedText(view.state)).state.doc.lines).toBe(3)
    undo(view)
    expect(savedText(view.state)).toBe("one\rtwo")

    const two = open("a\r\rb")
    two.dispatch({ changes: { from: 3, insert: "\n" } })
    expect(open(savedText(two.state)).state.doc.lines).toBe(4)
    undo(two)
    expect(savedText(two.state)).toBe("a\r\rb")
  })

  it("follow a replacement of the whole text", () => {
    const view = open("one\rtwo")
    const text = "1\n2\r3"
    view.dispatch({
      changes: { from: 0, to: 7, insert: withLineFeeds(text) },
      effects: resetLoneCrs(text),
    })
    expect(savedText(view.state)).toBe(text)
  })
})
