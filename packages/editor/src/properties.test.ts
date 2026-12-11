// Added by Rocky (not from Typbase).

/**
 * A note's properties header (ADR-0020) in the editor, driven through the
 * public `livePreview` extension on a real CodeMirror view. The host shows
 * the properties in its own panel, so live preview and read mode hide the
 * header; source mode shows it. Diagnostics the host adds (invalid YAML)
 * show beside the compile's own.
 */
import { forEachDiagnostic } from "@codemirror/lint"
import { EditorView } from "@codemirror/view"
import type { CompileResult, Diagnostic, Engine } from "@rocky/engine"
import { afterEach, describe, expect, it } from "vitest"

import {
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
    complete: () => Promise.resolve(null),
    hover: () => Promise.resolve(null),
    configure: () => Promise.resolve(),
    invalidate: () => Promise.resolve(),
    dispose() {},
  }
}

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
