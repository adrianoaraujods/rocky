import { history, undo } from "@codemirror/commands"
import { EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { WritingCommand } from "./items.ts"
import { noteInput } from "./note-input.ts"
import { type RunHost, runWriting } from "./run.ts"

// Jsdom has no layout: CodeMirror's measuring only needs the call.
Range.prototype.getClientRects = () => document.body.getClientRects()

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  vi.unstubAllGlobals()
})

function note(
  text: string,
  [anchor, head]: [number, number],
  { readOnly = false, clipboard = {} as Partial<Clipboard> } = {},
) {
  vi.stubGlobal("navigator", { ...navigator, clipboard })
  const tell = vi.fn<RunHost["tell"]>()
  const host: RunHost = {
    links: () => "wikilink",
    tell,
    chooseEmbed: () => {},
  }
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc: text,
      selection: { anchor, head },
      extensions: [
        history(),
        EditorState.readOnly.of(readOnly),
        noteInput(
          { language: "markdown", path: "Note.md", inVault: true },
          { commandOf: () => undefined, run: () => {}, openMenu: () => {} },
        ),
      ],
    }),
  })
  views.push(view)
  return {
    view,
    tell,
    run: (command: WritingCommand) => runWriting(command, view, host),
    text: () => view.state.doc.toString(),
    selected: () => {
      const { from, to } = view.state.selection.main
      return view.state.sliceDoc(from, to)
    },
  }
}

describe("a format", () => {
  const text = "One **two** three\n\n- four ==five==\n- `six` seven\n"
  it.each<WritingCommand>([
    "format-bold",
    "format-italic",
    "format-strikethrough",
    "format-highlight",
    "highlight-red",
    "highlight-purple",
    "format-code",
    "format-math",
    "format-comment",
  ])("%s given twice gives back the text", (command) => {
    // From the head back to the anchor, over three paragraphs.
    const { view, run, selected } = note(text, [text.length - 2, 2])
    const before = view.state.selection
    run(command)
    expect(view.state.doc.toString()).not.toBe(text)
    expect(selected()).toContain("thre")
    expect(view.state.selection.main.head).toBeLessThan(
      view.state.selection.main.anchor,
    )

    run(command)
    expect(view.state.doc.toString()).toBe(text)
    expect(view.state.selection.eq(before)).toBe(true)
  })

  it("is one step to undo", () => {
    const { view, run, text: now, selected } = note("one\n\ntwo", [0, 8])
    run("format-bold")
    run("format-italic")
    expect(now()).toBe("***one***\n\n***two***")
    undo(view)
    expect(now()).toBe("**one**\n\n**two**")
    undo(view)
    expect(now()).toBe("one\n\ntwo")
    expect(selected()).toBe("one\n\ntwo")
  })

  it("says so when the text cannot have it", () => {
    const { run, text: now, tell } = note("```\na\n```", [4, 5])
    run("format-bold")
    expect(now()).toBe("```\na\n```")
    expect(tell).toHaveBeenLastCalledWith(
      "“Bold” can't be used on the text selected.",
    )
  })
})

describe("the clipboard", () => {
  it("says to use the keys when it may not be read", async () => {
    const { run, tell, text } = note("a", [1, 1], {
      clipboard: { readText: () => Promise.reject(new Error("denied")) },
    })
    run("paste")
    await vi.waitFor(() =>
      expect(tell).toHaveBeenLastCalledWith(
        "Rocky may not read the clipboard here. Use Ctrl+V to paste.",
      ),
    )
    expect(text()).toBe("a")
  })

  it("puts its text over the selection as it is by then", async () => {
    const clipboard = new EventTarget()
    const read = new Promise<string>((resolve) =>
      clipboard.addEventListener("read", () => resolve("2")),
    )
    const { run, text, view } = note("one two", [0, 3], {
      clipboard: { readText: () => read },
    })
    run("paste-plain-text")
    view.dispatch({ selection: { anchor: 4, head: 7 } })
    clipboard.dispatchEvent(new Event("read"))
    await vi.waitFor(() => expect(text()).toBe("one 2"))
  })

  it("cuts nothing that was not copied", async () => {
    const { run, tell, text } = note("one two", [0, 3], {
      clipboard: { writeText: () => Promise.reject(new Error("denied")) },
    })
    run("cut")
    await vi.waitFor(() =>
      expect(tell).toHaveBeenLastCalledWith(
        "The text could not be copied: denied. Use Ctrl+C.",
      ),
    )
    expect(text()).toBe("one two")
  })

  it("cuts what it copied", async () => {
    const writeText = vi.fn<Clipboard["writeText"]>(async () => {})
    const { run, text } = note("one two", [0, 4], { clipboard: { writeText } })
    run("cut")
    await vi.waitFor(() => expect(text()).toBe("two"))
    expect(writeText).toHaveBeenCalledWith("one ")
  })
})

it("nothing changes a note that is only read", () => {
  const { run, text, tell, selected } = note("one", [0, 0], { readOnly: true })
  run("paragraph-heading-1")
  expect(text()).toBe("one")
  expect(tell).toHaveBeenCalledWith(
    "The note can't be changed while it is only read.",
  )
  run("select-all")
  expect(selected()).toBe("one")
})
