/**
 * Completions inside `link("…")` destinations (issue #63, scheme-less per
 * ADR-0030): note names while a name is typed, and the note's headings once
 * the target carries a `#`. The host is a
 * stand-in that records what it was asked for and answers from fixed data.
 */
import {
  acceptCompletion,
  autocompletion,
  completionStatus,
  currentCompletions,
  startCompletion,
} from "@codemirror/autocomplete"
import { type Extension, EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { Engine } from "@rocky/engine"
import { afterEach, describe, expect, it } from "vitest"

import { type RockyCompletion, livePreview, rockyCompletions } from "./index.ts"

const views: EditorView[] = []

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.remove()
    view.destroy()
  }
})

/** A view on a real (attached) DOM node, with the given extensions. */
function editor(doc: string, extensions: Extension[]): EditorView {
  const parent = document.createElement("div")
  document.body.append(parent)
  const view = new EditorView({ doc, parent, extensions })
  views.push(view)
  return view
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 20))
}

function focusAt(view: EditorView, pos: number): void {
  if (!view.hasFocus) view.focus()
  view.dispatch({ selection: EditorSelection.cursor(pos) })
}

/** A host that records the targets it was asked for and answers `answers`. */
function host(answers: Record<string, RockyCompletion[]>) {
  const asked: string[] = []
  const source = (target: string): RockyCompletion[] => {
    asked.push(target)
    return answers[target] ?? []
  }
  return { asked, source }
}

/** An engine that answers nothing, so only the rocky source completes. */
function fakeEngine(): Engine {
  return {
    compile: () => Promise.resolve({ frames: [], defs: null, diagnostics: [] }),
    highlight: () => Promise.resolve([]),
    prose: () => Promise.resolve([]),
    complete: () => Promise.resolve(null),
    hover: () => Promise.resolve(null),
    configure: () => Promise.resolve(),
    invalidate: () => Promise.resolve([]),
    dispose() {},
  }
}

describe("link destination completions", () => {
  it("suggests note names inside a link destination", async () => {
    const doc = '#link("Ide")[x]'
    const { asked, source } = host({
      Ide: [{ label: "Ideas" }, { label: "Projects" }],
    })
    const view = editor(doc, [autocompletion(), rockyCompletions(source)])
    focusAt(view, doc.indexOf('")'))

    startCompletion(view)
    await settle()

    expect(asked).toEqual(["Ide"])
    expect(completionStatus(view.state)).toBe("active")
    // CodeMirror filters the offer against what was typed: "Projects" does
    // not match "Ide".
    expect(currentCompletions(view.state).map(({ label }) => label)).toEqual([
      "Ideas",
    ])

    // CodeMirror ignores an accept within 75ms of the list opening.
    await settle()
    acceptCompletion(view)
    expect(view.state.doc.toString()).toBe('#link("Ideas")[x]')
  })

  it("switches to the note's headings once the target carries a #", async () => {
    const doc = '#link("Ideas")[x]'
    const { asked, source } = host({
      Ideas: [{ label: "Ideas" }],
      "Ideas#": [{ label: "intro" }],
    })
    const view = editor(doc, [autocompletion(), rockyCompletions(source)])
    focusAt(view, doc.indexOf('")'))

    startCompletion(view)
    await settle()

    expect(asked).toEqual(["Ideas"])
    expect(currentCompletions(view.state).map(({ label }) => label)).toEqual([
      "Ideas",
    ])

    // Typing the `#` switches the offer to the note's headings, which are
    // inserted after the `#` (issue #63). The selection follows the `#`
    // explicitly: a programmatic insert would leave the cursor before it.
    view.dispatch({
      changes: { from: doc.indexOf('")'), insert: "#" },
      selection: EditorSelection.cursor(doc.indexOf('")') + 1),
    })
    startCompletion(view)
    await settle()

    expect(asked).toEqual(["Ideas", "Ideas#"])
    expect(currentCompletions(view.state).map(({ label }) => label)).toEqual([
      "intro",
    ])

    await settle()
    acceptCompletion(view)
    expect(view.state.doc.toString()).toBe('#link("Ideas#intro")[x]')
  })

  it("stays out of destinations that are not vault links", async () => {
    const doc = '#link("other:Ide")[x]'
    const { asked, source } = host({})
    const view = editor(doc, [autocompletion(), rockyCompletions(source)])
    focusAt(view, doc.indexOf('")'))

    startCompletion(view)
    await settle()

    expect(asked).toEqual([])
    expect(completionStatus(view.state)).toBeNull()
  })

  it("ignores a caret that is not inside a string", async () => {
    const doc = "#text(fill: red)[Hi]"
    const { asked, source } = host({})
    const view = editor(doc, [autocompletion(), rockyCompletions(source)])
    focusAt(view, doc.indexOf("red"))

    startCompletion(view)
    await settle()

    expect(asked).toEqual([])
  })

  it("coexists with the engine's Typst completions", async () => {
    const doc = '#link("Ide")[x]'
    const { asked, source } = host({ Ide: [{ label: "Ideas" }] })
    const view = editor(doc, [
      livePreview({ engine: fakeEngine(), path: "Note.typ" }),
      rockyCompletions(source),
    ])
    focusAt(view, doc.indexOf('")'))

    startCompletion(view)
    await settle()

    expect(asked).toEqual(["Ide"])
    expect(currentCompletions(view.state).map(({ label }) => label)).toEqual([
      "Ideas",
    ])
  })
})
