import { history, redo, undo } from "@codemirror/commands"
import { EditorState, type TransactionSpec } from "@codemirror/state"
import { describe, expect, it } from "vitest"

import {
  documentText,
  fileText,
  lineEndings,
  resetLineEndings,
  toDocPosition,
  toFileOffset,
} from "./line-endings.ts"

const open = (text: string) =>
  EditorState.create({
    doc: text,
    extensions: [
      lineEndings(text),
      EditorState.lineSeparator.of("\n"),
      history(),
    ],
  })
const edit = (state: EditorState, spec: TransactionSpec) =>
  state.update(spec).state

const MIXED = "a\r\nb\nc\r\nd\re\r\n"

describe("the line endings of a file", () => {
  it.each([
    "",
    "one",
    "a\nb\n",
    "a\r\nb\r\n",
    "a\rb",
    MIXED,
    "\r\n\r\r\n\n",
    "\n\r",
  ])("are written back as they were: %j", (text) => {
    const state = open(text)
    expect(state.doc.toString()).not.toContain("\r")
    expect(fileText(state)).toBe(text)
  })

  it("a new line gets what most of the file uses, however it is written", () => {
    let state = open("a\r\nb\r\nc\n")
    state = edit(state, { changes: { from: 1, insert: "\n1\r\n2" } })
    expect(fileText(state)).toBe("a\r\n1\r\n2\r\nb\r\nc\n")
  })

  it("untouched lines keep theirs in a file that mixes them", () => {
    let state = open(MIXED)
    state = edit(state, { changes: { from: 2, to: 3, insert: "B\nB" } })
    expect(fileText(state)).toBe("a\r\nB\r\nB\nc\r\nd\re\r\n")
    // Before and after an odd line break, and over it.
    state = open(MIXED)
    state = edit(state, { changes: { from: 3, insert: "1" } })
    state = edit(state, { changes: { from: 5, insert: "2" } })
    expect(fileText(state)).toBe("a\r\nb1\n2c\r\nd\re\r\n")
    state = edit(state, { changes: { from: 4, to: 5 } })
    expect(fileText(state)).toBe("a\r\nb12c\r\nd\re\r\n")
  })

  it("a lone carriage return never joins a line break put after it", () => {
    for (const text of ["one\rtwo", "a\r\rb", "a\nb\rc\r\n"]) {
      const before = open(text)
      for (let line = 1; line <= before.doc.lines; line++) {
        const { from } = before.doc.line(line)
        const after = edit(before, { changes: { from, insert: "\n" } })
        expect(documentText(fileText(after))).toBe(after.doc.toString())
      }
    }
  })

  it("undo and redo give the exact file back", () => {
    let state = open(MIXED)
    const dispatch = (transaction: { state: EditorState }) => {
      state = transaction.state
    }
    state = edit(state, { changes: { from: 0, to: 7, insert: "x" } })
    const changed = fileText(state)
    expect(changed).toBe("x\re\r\n")
    undo({ state, dispatch })
    expect(fileText(state)).toBe(MIXED)
    redo({ state, dispatch })
    expect(fileText(state)).toBe(changed)
    undo({ state, dispatch })
    expect(fileText(state)).toBe(MIXED)
  })

  it("text written over an odd line break is not lost", () => {
    const state = edit(open("a\r\nb\nc\n"), {
      changes: { from: 1, to: 2, insert: "XYZ" },
    })
    expect(fileText(state)).toBe("aXYZb\nc\n")
    const broken = edit(open("a\r\nb\nc\n"), {
      changes: { from: 1, to: 2, insert: "\n\n" },
    })
    expect(fileText(broken)).toBe("a\n\nb\nc\n")
  })

  it("undo gives them back after deletions that are undone together", () => {
    const text = "a\r\n\r\nb\nc\nd\n"
    let state = open(text)
    for (const from of [2, 1])
      state = edit(state, {
        changes: { from, to: from + 1 },
        userEvent: "delete.backward",
      })
    expect(fileText(state)).toBe("ab\nc\nd\n")
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state
      },
    })
    expect(fileText(state)).toBe(text)
  })

  it("follow the file when its text is replaced from outside", () => {
    const state = open("a\nb\n")
    const next = edit(state, {
      changes: { from: 0, to: 4, insert: documentText(MIXED) },
      effects: resetLineEndings(MIXED),
    })
    expect(fileText(next)).toBe(MIXED)
    expect(next.doc.toString()).toBe("a\nb\nc\nd\ne\n")
  })

  it("a position in the document and one in the file are told apart", () => {
    const state = open(MIXED)
    for (const letter of "abcde") {
      const at = state.doc.toString().indexOf(letter)
      expect(toFileOffset(state, at)).toBe(MIXED.indexOf(letter))
      expect(toDocPosition(state, MIXED.indexOf(letter))).toBe(at)
    }
    expect(toDocPosition(state, 999)).toBe(state.doc.length)
  })
})
