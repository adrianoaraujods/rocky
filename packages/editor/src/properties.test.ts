// Added by Rocky (not from Typbase).

/**
 * A note's properties header (ADR-0020) in the editor, driven through the
 * public `livePreview` extension on a real CodeMirror view. The host shows
 * the properties in its own panel, so live preview and read mode hide the
 * header; source mode shows it. Diagnostics the host adds (invalid YAML)
 * show beside the compile's own.
 */
import {
  copyLineUp,
  deleteCharBackward,
  deleteCharForward,
  deleteLine,
  insertNewlineAndIndent,
  moveLineUp,
  selectAll,
  undo,
} from "@codemirror/commands"
import { forEachDiagnostic } from "@codemirror/lint"
import { EditorView } from "@codemirror/view"
import type { CompileResult, Diagnostic, Engine } from "@rocky/engine"
import { afterEach, describe, expect, it } from "vitest"

import {
  external,
  hostDiagnosticsEffect,
  livePreview,
  type PreviewMode,
  previewModeEffect,
} from "./index.ts"

const header = "/*---\ntitle: Ideas\ntags: [work\n---*/"
const note = `${header}\n= Ideas\n\nA paragraph.`

/** Renders every block (lines up to a blank line) as a frame naming it. */
function engine(diagnostics: Diagnostic[] = []): Engine {
  return {
    compile({ text }): Promise<CompileResult> {
      const frames = [...text.matchAll(/[^\n]+(\n[^\n]+)*/g)].map((match) => ({
        from: match.index,
        to: match.index + match[0].length,
        hash: match.index,
        svg: `<svg viewBox="0 0 400 40"><text>${match[0]}</text></svg>`,
        width: 400,
        height: 40,
        xOffset: 0,
        yOffset: 0,
        textTop: 4,
      }))
      return Promise.resolve({ frames, defs: null, diagnostics })
    },
    highlight: () => Promise.resolve([]),
    prose: () => Promise.resolve([]),
    complete: () => Promise.resolve(null),
    hover: () => Promise.resolve(null),
    configure: () => Promise.resolve(),
    invalidate: () => Promise.resolve([]),
    dispose() {},
  }
}

// jsdom lays nothing out, and CodeMirror measures to move by lines.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

const views: EditorView[] = []

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.remove()
    view.destroy()
  }
})

function editor(
  doc: string,
  mode: PreviewMode = "live",
  diagnostics: Diagnostic[] = [],
): EditorView {
  const parent = document.createElement("div")
  document.body.append(parent)
  const view = new EditorView({
    doc,
    parent,
    extensions: livePreview({
      engine: engine(diagnostics),
      path: "N.typ",
      mode,
    }),
  })
  views.push(view)
  return view
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 20))
}

const yamlError: Diagnostic = {
  from: note.indexOf("[work"),
  to: note.indexOf("[work") + 1,
  severity: "error",
  message: "unclosed bracket '['",
  hints: [],
}

describe("properties header", () => {
  it("is hidden in live preview and read mode", async () => {
    for (const mode of ["live", "read"] as const) {
      const view = editor(note, mode)
      await settle()

      const text = view.contentDOM.textContent ?? ""
      expect(text).not.toContain("/*---")
      expect(text).not.toContain("title: Ideas")
      expect(text).toContain("= Ideas")
      expect(text).toContain("A paragraph.")
    }
  })

  it("takes a change to the file, such as a link updated by a rename", async () => {
    const view = editor(note)
    await settle()
    const from = note.indexOf("title: Ideas") + "title: ".length
    const changes = { from, to: from + "Ideas".length, insert: "Plans" }

    view.dispatch({ changes })
    expect(view.state.doc.toString()).toBe(note)
    view.dispatch({ changes, annotations: external.of(true) })
    expect(view.state.doc.toString()).toBe(note.replace("Ideas", "Plans"))
  })

  it("keeps the caret out of the hidden header", async () => {
    const view = editor(note)
    await settle()

    view.focus()
    view.dispatch({ selection: { anchor: 3 } })
    expect(view.state.selection.main.head).toBe(note.indexOf("= Ideas"))

    // Source mode lets the caret in.
    view.dispatch({ effects: previewModeEffect.of("source") })
    view.dispatch({ selection: { anchor: 3 } })
    expect(view.state.selection.main.head).toBe(3)
  })

  it("is shown in source mode, and shown again when leaving live preview for it", async () => {
    const view = editor(note, "source")
    await settle()
    expect(view.contentDOM.textContent).toContain("title: Ideas")

    view.dispatch({ effects: previewModeEffect.of("live") })
    await settle()
    expect(view.contentDOM.textContent).not.toContain("title: Ideas")

    view.dispatch({ effects: previewModeEffect.of("source") })
    await settle()
    expect(view.contentDOM.textContent).toContain("title: Ideas")
  })

  it("is shown when it is never closed", async () => {
    const view = editor("/*---\ntitle: Ideas\n= Ideas")
    await settle()
    view.dispatch({ effects: previewModeEffect.of("source") })
    await settle()
    expect(view.contentDOM.textContent).toContain("title: Ideas")
  })
})

function type(view: EditorView, text: string): void {
  view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" })
}

describe("edits next to the hidden header", () => {
  const HEADER = "/*---\ntitle: Ideas\n---*/\n"

  it.each([
    ["a closing line", HEADER],
    ["spaces after the closing line", HEADER.replace("*/", "*/ \t")],
  ])("leave it whole: %s", async (_name, head) => {
    const doc = `${head}First\nSecond\n`
    const view = editor(doc)
    await settle()
    const text = () => view.state.doc.toString()
    view.focus()
    view.dispatch({ selection: { anchor: 0 } })
    expect(view.state.selection.main.head).toBe(head.length)

    deleteCharBackward(view)
    moveLineUp(view)
    expect(text()).toBe(doc)
    type(view, "x")
    expect(text()).toBe(`${head}xFirst\nSecond\n`)
    undo(view)
    expect(text()).toBe(doc)
    deleteLine(view)
    expect(text()).toBe(`${head}Second\n`)
    undo(view)

    selectAll(view)
    view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut" })
    expect(text()).toBe(head)
    deleteCharBackward(view)
    deleteCharForward(view)
    expect(text()).toBe(head)
    type(view, "new")
    expect(text()).toBe(`${head}new`)
  })

  it("start the body on a new line when nothing follows the header", async () => {
    const doc = HEADER.trimEnd()
    const view = editor(doc)
    await settle()
    const text = () => view.state.doc.toString()
    view.focus()
    deleteCharBackward(view)
    deleteCharForward(view)
    deleteLine(view)
    copyLineUp(view)
    expect(text()).toBe(doc)
    type(view, "x")
    type(view, "y")
    expect(text()).toBe(`${doc}\nxy`)
    expect(view.contentDOM.textContent).toContain("xy")
    undo(view)
    expect(text()).toBe(doc)
    insertNewlineAndIndent(view)
    expect(text()).toBe(`${doc}\n\n`)
    undo(view)
    // A line copied whole is pasted above the caret's line.
    view.dispatch({
      changes: { from: doc.lastIndexOf("\n") + 1, insert: "line\n" },
      selection: { anchor: doc.length + 5 },
      userEvent: "input.paste",
    })
    expect(text()).toBe(`${doc}\nline\n`)
    expect(view.state.selection.main.head).toBe(text().length)
  })

  it("let an empty first line be deleted", async () => {
    const view = editor(`${HEADER}\n\nSecond\n`)
    await settle()
    view.focus()
    view.dispatch({ selection: { anchor: HEADER.length } })
    deleteLine(view)
    expect(view.state.doc.toString()).toBe(`${HEADER}\nSecond\n`)
    // jsdom has no lines to move the caret by.
    view.dispatch({ selection: { anchor: HEADER.length } })
    deleteLine(view)
    expect(view.state.doc.toString()).toBe(`${HEADER}Second\n`)
  })

  it("put what is dropped on the header at the start of the body", async () => {
    for (const [doc, dropped] of [
      [`${HEADER}Body`, `${HEADER}linkBody`],
      [HEADER.trimEnd(), `${HEADER}link`],
    ]) {
      const view = editor(doc)
      await settle()
      view.dispatch({
        changes: { from: 0, insert: "link" },
        userEvent: "input.drop",
      })
      expect(view.state.doc.toString()).toBe(dropped)
      expect(view.state.selection.main.head).toBe(HEADER.length + 4)
    }
  })

  it("never leave the caret in it: undo, and leaving source mode", async () => {
    const view = editor(`${HEADER}Body`, "source")
    await settle()
    view.dispatch({ selection: { anchor: 8 } })
    type(view, "x")
    view.dispatch({ effects: previewModeEffect.of("live") })
    expect(view.state.selection.main.head).toBe(HEADER.length + 1)
    undo(view)
    expect(view.state.doc.toString()).toBe(`${HEADER}Body`)
    expect(view.state.selection.main.head).toBe(HEADER.length)
  })

  it("are free in source mode, for the panel, and for a preview's own text", async () => {
    const view = editor(`${HEADER}Body`)
    await settle()
    const panel = { from: 6, to: 11, insert: "name" }
    view.dispatch({ changes: panel, userEvent: "input.properties" })
    expect(view.state.doc.line(2).text).toBe("name: Ideas")

    view.dispatch({ effects: previewModeEffect.of("source") })
    view.dispatch({ selection: { anchor: view.state.doc.line(4).from } })
    deleteCharBackward(view)
    expect(view.state.doc.line(3).text).toBe("---*/Body")

    const mirror = editor(`${HEADER}Body`, "read")
    await settle()
    mirror.dispatch({ changes: panel })
    expect(mirror.state.doc.line(2).text).toBe("name: Ideas")
  })
})

describe("host diagnostics", () => {
  it("show beside the compile's diagnostics and outlive later compiles", async () => {
    const compileError: Diagnostic = {
      from: note.indexOf("A paragraph"),
      to: note.indexOf("A paragraph") + 1,
      severity: "warning",
      message: "from the compile",
      hints: [],
    }
    const view = editor(note, "live", [compileError])
    await settle()

    view.dispatch({ effects: hostDiagnosticsEffect.of([yamlError]) })
    await settle()
    view.dispatch({ changes: { from: note.length, insert: " More." } })
    await settle()

    const messages: string[] = []
    forEachDiagnostic(view.state, ({ message }) => messages.push(message))
    expect(messages.toSorted()).toEqual([
      "from the compile",
      "unclosed bracket '['",
    ])
  })

  it("show in source mode, which does not compile", async () => {
    const view = editor(note, "source")
    await settle()

    view.dispatch({ effects: hostDiagnosticsEffect.of([yamlError]) })
    await settle()

    expect(view.dom.querySelectorAll(".cm-lint-marker-error")).toHaveLength(1)

    view.dispatch({ effects: hostDiagnosticsEffect.of([]) })
    await settle()
    expect(view.dom.querySelectorAll(".cm-lint-marker-error")).toHaveLength(0)
  })
})
