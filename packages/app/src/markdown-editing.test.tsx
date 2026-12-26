import { language, syntaxTree } from "@codemirror/language"
import type { EditorView } from "@codemirror/view"
import { fileText } from "@rocky/editor"
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { MarkdownTab, type MarkdownTabProps } from "./markdown-tab.tsx"

afterEach(cleanup)

/** Opens a note with the cursor where `source` has a `|`. */
async function openNote(source: string) {
  const at = source.indexOf("|")
  const text = source.slice(0, at) + source.slice(at + 1)
  const client: MarkdownTabProps["client"] = {
    readFile: async () => new TextEncoder().encode(text),
    writeFile: async () => {},
    readProperties: async () => ({
      properties: [],
      title: null,
      header: null,
      error: null,
    }),
    writeProperties: async (before) => before,
    resolveLink: async () => ({ status: "missing", heading: null }),
    resolveParent: async () => ({ status: "missing" }),
  }
  let opened: EditorView | null = null
  render(
    <MarkdownTab
      client={client}
      file={{ path: "Note.md", name: "Note.md" }}
      onFollowLink={() => {}}
      onView={(view) => {
        opened = view
      }}
    />,
  )
  await waitFor(() => expect(opened?.state.facet(language)).toBeTruthy())
  const view = opened as unknown as EditorView
  const before = source.slice(0, at).replaceAll("\r\n", "\n").length
  act(() => view.dispatch({ selection: { anchor: before } }))
  expect(syntaxTree(view.state).length).toBe(view.state.doc.length)
  return {
    enter() {
      fireEvent.keyDown(view.contentDOM, { key: "Enter", keyCode: 13 })
    },
    type(insert: string) {
      act(() => view.dispatch(view.state.replaceSelection(insert)))
    },
    text: () => fileText(view.state),
  }
}

describe.each([
  ["LF", "\n"],
  ["CRLF", "\r\n"],
])("Enter in a list of a note with %s", (_name, lineBreak) => {
  const lines = (text: string) => `Start\n\n${text}`.replaceAll("\n", lineBreak)

  it.each([
    ["a bullet", "- one\n- two|", "- one\n- two\n- x"],
    ["the middle of an item", "- on|e\n- two", "- on\n- xe\n- two"],
    ["a number", "1. one\n2. two|\n3. three", "1. one\n2. two\n3. x\n4. three"],
    ["a task", "- [x] one|", "- [x] one\n- [ ] x"],
    ["a numbered task", "1. [ ] one|", "1. [ ] one\n2. [ ] x"],
    [
      "a done numbered task, and numbers those after it",
      "1) [x] one|\n2) [ ] two",
      "1) [x] one\n2) [ ] x\n3) [ ] two",
    ],
    ["the middle of a numbered task", "1. [ ] on|e", "1. [ ] on\n2. [ ] xe"],
    ["a quoted numbered task", "> 1. [ ] one|", "> 1. [ ] one\n> 2. [ ] x"],
    [
      "a numbered task in a task",
      "- [ ] one\n  1. [ ] two|",
      "- [ ] one\n  1. [ ] two\n  2. [ ] x",
    ],
    [
      "numbered tasks with blank lines",
      "1. [ ] one\n\n2. [ ] two|",
      "1. [ ] one\n\n2. [ ] two\n\n3. [ ] x",
    ],
    [
      "a line under a numbered task",
      "1. [ ] one\n   two|",
      "1. [ ] one\n   two\n   x",
    ],
    ["the start of a numbered task's box", "1. |[ ] one", "1.\n2. x[ ] one"],
    ["a nested item", "- one\n  - two|", "- one\n  - two\n  - x"],
    ["a tab-indented item", "- one\n\t- two|", "- one\n\t- two\n\t- x"],
    [
      "a tab-indented task",
      "- one\n\t- [ ] two|\n",
      "- one\n\t- [ ] two\n\t- [ ] x\n",
    ],
    ["a quoted item", "> - one|", "> - one\n> - x"],
    ["a quoted task", "> - [ ] one|", "> - [ ] one\n> - [ ] x"],
    ["a list with blank lines", "- one\n\n- two|", "- one\n\n- two\n\n- x"],
  ])("goes on with %s", async (_what, before, after) => {
    const note = await openNote(lines(before))
    note.enter()
    note.type("x")
    expect(note.text()).toBe(lines(after))
  })

  it.each([
    ["a bullet", "- one\n- |", "- one\nout"],
    ["a bullet with text after", "- one\n- |\n\nend", "- one\nout\n\nend"],
    ["a bullet after three", "- 1\n- 2\n- |", "- 1\n- 2\nout"],
    ["the only bullet", "- |", "out"],
    ["a number", "1. one\n2. |", "1. one\nout"],
    ["a task", "- [ ] one\n- [ ] |", "- [ ] one\nout"],
    [
      "a nested item, one level",
      "- one\n  - two\n  - |",
      "- one\n  - two\n- out",
    ],
    [
      "a tab-indented item, one level",
      "- one\n\t- two\n\t- |",
      "- one\n\t- two\n- out",
    ],
    [
      "a nested number, one level",
      "1. one\n   - two\n   - |",
      "1. one\n   - two\n2. out",
    ],
    [
      "a nested task, one level",
      "- [ ] one\n  - [ ] |",
      "- [ ] one\n- [ ] out",
    ],
    ["a numbered task", "1. [ ] one\n2. [ ] |", "1. [ ] one\nout"],
    ["the only numbered task", "1. [ ] |", "out"],
    [
      "a numbered task between others",
      "1. [ ] one\n2. [ ] |\n3. [ ] two",
      "1. [ ] one\nout\n2. [ ] two",
    ],
    [
      "a numbered task in a numbered task, one level",
      "1. [x] one\n   1. [ ] |",
      "1. [x] one\n2. [ ] out",
    ],
    [
      "a task in a numbered task, one level",
      "1. [ ] one\n   - [ ] |",
      "1. [ ] one\n2. [ ] out",
    ],
    [
      "a numbered task in a number, one level",
      "1. one\n   1. [ ] |",
      "1. one\n2. out",
    ],
    [
      "a quoted numbered task, not the quote",
      "> 1. [ ] one\n> 2. [ ] |",
      "> 1. [ ] one\n> out",
    ],
    ["a numbered task right under text", "Steps:\n1. [ ] |", "Steps:\nout"],
    [
      "the first numbered task in a task, one level",
      "- [ ] one\n  1. [ ] |",
      "- [ ] one\n- [ ] out",
    ],
    [
      "the first numbered task in a numbered one, one level",
      "1. [ ] one\n   1. [ ] |",
      "1. [ ] one\n2. [ ] out",
    ],
    [
      "a numbered task under a quote's text",
      "> one\n> 1. [ ] |",
      "> one\n> out",
    ],
    [
      "a bullet in a numbered task, one level",
      "1. [ ] one\n   - two\n   - |",
      "1. [ ] one\n   - two\n2. [ ] out",
    ],
    ["a quoted item, not the quote", "> - one\n> - |", "> - one\n> out"],
    [
      "a quoted task, not the quote",
      "> - [ ] one\n> - [ ] |",
      "> - [ ] one\n> out",
    ],
  ])("leaves the list from an empty item: %s", async (_what, before, after) => {
    const note = await openNote(lines(before))
    note.enter()
    note.type("out")
    expect(note.text()).toBe(lines(after))
  })

  // Text right under a quote's own is still in the quote, so a blank line goes
  // between them.
  it.each([
    ["a quote", "> one\n> |", "> one\n\nout"],
    ["a quote without the space", ">one\n>|", ">one\n\nout"],
    ["a quote with text after", "> one\n> |\n\nend", "> one\n\nout\n\nend"],
    ["the middle of a quote", "> one\n> |\n> two", "> one\n\nout\n> two"],
    ["the only line of a quote", "> |", "out"],
    [
      "a callout",
      "> [!note] Title\n> one\n> |",
      "> [!note] Title\n> one\n\nout",
    ],
    ["a callout's title", "> [!note]+ Title\n> |", "> [!note]+ Title\n\nout"],
    ["a quote with a blank line", "> one\n>\n> |", "> one\n\nout"],
    [
      "a nested quote, one level",
      "> one\n> > two\n> > |",
      "> one\n> > two\n>\n> out",
    ],
    ["the quote around a nested one", "> > two\n> >\n> |", "> > two\n> >\nout"],
    ["a nested quote without spaces", ">> two\n>> |", ">> two\n>\n>out"],
    [
      "a nested callout, one level",
      "> [!note] A\n> > [!tip] B\n> > |",
      "> [!note] A\n> > [!tip] B\n>\n> out",
    ],
    ["a quote in a list", "- > one\n  > |", "- > one\n\n  out"],
    ["a quote that starts an item", "- one\n- > |", "- one\n- out"],
    ["a quote under a list of its own", "> - one\n>\n> |", "> - one\n\nout"],
  ])(
    "leaves the quote from an empty line: %s",
    async (_what, before, after) => {
      const note = await openNote(lines(before))
      note.enter()
      note.type("out")
      expect(note.text()).toBe(lines(after))
    },
  )

  it("leaves a list, then its quote, one level at a time", async () => {
    const note = await openNote(lines("> > - one\n> > - |"))
    for (const after of [
      "> > - one\n> > ",
      "> > - one\n>\n> ",
      "> > - one\n\n",
    ]) {
      note.enter()
      expect(note.text()).toBe(lines(after))
    }
  })

  it.each([
    ["with text", "> one|", "> one\n> x"],
    ["in code", "> ```\n> |\n> ```", "> ```\n> \nx\n> ```"],
    ["in a formula", "> $$\n> a\n> |\n> $$", "> $$\n> a\n>\n> x\n> $$"],
    [
      "in an HTML comment",
      "> <!--\n> a\n> |\n> -->",
      "> <!--\n> a\n> \nx\n> -->",
    ],
    ["before its mark", "> one\n|> ", "> one\n\nx> "],
  ])("does not leave a quote from a line %s", async (_what, before, after) => {
    const note = await openNote(lines(before))
    note.enter()
    note.type("x")
    expect(note.text()).toBe(lines(after))
  })
})

it("pasted text gets the note's line endings", async () => {
  const note = await openNote("one\r\n|\r\n")
  note.type("a\nb\r\nc")
  expect(note.text()).toBe("one\r\na\r\nb\r\nc\r\n")
})
