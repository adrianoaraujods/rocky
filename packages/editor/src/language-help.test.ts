/**
 * Language help in the editor (syntax highlighting, autocomplete and compile
 * diagnostics), driven through the public `livePreview` extension on a real
 * CodeMirror view. The engine is a stand-in that renders each top-level block
 * as a frame and answers highlight and completion queries from fixed data.
 */
import {
  acceptCompletion,
  completionStatus,
  currentCompletions,
  startCompletion,
} from "@codemirror/autocomplete"
import { EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type {
  CompileResult,
  Completions,
  Diagnostic,
  Engine,
  Highlight,
  NoteInput,
} from "@rocky/engine"
import { afterEach, describe, expect, it } from "vitest"

import { livePreview } from "./index.ts"

const note = ["= Title", "", "#text(fill: red)[Hi]", "", "Last words."].join(
  "\n",
)

type Answers = {
  diagnostics?: (text: string) => Diagnostic[]
  highlight?: (text: string) => Highlight[] | Promise<Highlight[]>
  complete?: (text: string, pos: number) => Completions | null
}

function render({ text }: NoteInput, answers: Answers): CompileResult {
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
  return {
    frames,
    defs: null,
    diagnostics: answers.diagnostics?.(text) ?? [],
  }
}

function fakeEngine(answers: Answers = {}): Engine & { completions: number } {
  const engine = {
    completions: 0,
    compile: (input: NoteInput) => Promise.resolve(render(input, answers)),
    prose: () => Promise.resolve([]),
    highlight: ({ text }: { text: string }) =>
      Promise.resolve(answers.highlight?.(text) ?? []),
    complete: ({ text, pos }: { text: string; pos: number }) => {
      engine.completions++
      return Promise.resolve(answers.complete?.(text, pos) ?? null)
    },
    hover: () => Promise.resolve(null),
    configure: () => Promise.resolve(),
    invalidate: () => Promise.resolve([]),
    dispose() {},
  }
  return engine
}

const views: EditorView[] = []

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.remove()
    view.destroy()
  }
})

function editor(engine: Engine, doc = note): EditorView {
  const parent = document.createElement("div")
  document.body.append(parent)
  const view = new EditorView({
    doc,
    parent,
    extensions: livePreview({ engine, path: "Note.typ" }),
  })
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

/** Text of every element in the editor's content matching `selector`. */
function texts(view: EditorView, selector: string): string[] {
  return [...view.contentDOM.querySelectorAll(selector)].map(
    (element) => element.textContent ?? "",
  )
}

describe("syntax highlighting", () => {
  it("colours the source of the block being edited", async () => {
    const view = editor(
      fakeEngine({
        highlight: (text) => [
          { from: 0, to: 7, tag: "typ-heading typ-heading-level-1" },
          {
            from: text.indexOf("text"),
            to: text.indexOf("text") + 4,
            tag: "typ-func",
          },
        ],
      }),
    )
    await settle()

    focusAt(view, note.indexOf("fill"))
    await settle()

    expect(texts(view, ".typ-func")).toEqual(["text"])
  })

  it("keeps colours on their text while the next highlight is on its way", async () => {
    let calls = 0
    const view = editor(
      fakeEngine({
        highlight: (text) => {
          calls++
          // Only the first answer arrives; later ones carry nothing.
          if (calls > 1) return new Promise<Highlight[]>(() => {})
          const at = text.indexOf("text")
          return [{ from: at, to: at + 4, tag: "typ-func" }]
        },
      }),
    )
    await settle()
    focusAt(view, note.indexOf("#text"))
    view.dispatch({ changes: { from: note.indexOf("#text"), insert: "A " } })
    await settle()

    expect(texts(view, ".typ-func")).toEqual(["text"])
  })
})

describe("autocomplete", () => {
  it("offers the engine's completions and inserts the chosen one", async () => {
    const doc = "Before.\n\n#tex"
    const view = editor(
      fakeEngine({
        complete: (_text, pos) => ({
          from: pos - 3,
          options: [
            { label: "text", kind: "func", detail: "Customizes text." },
            { label: "text-size", kind: "constant" },
          ],
        }),
      }),
      doc,
    )
    await settle()
    focusAt(view, doc.length)

    startCompletion(view)
    await settle()

    expect(completionStatus(view.state)).toBe("active")
    expect(currentCompletions(view.state).map(({ label }) => label)).toEqual([
      "text",
      "text-size",
    ])

    // CodeMirror ignores an accept within 75ms of the list opening.
    await settle()
    acceptCompletion(view)
    expect(view.state.doc.toString()).toBe("Before.\n\n#text")
  })

  it("fills a snippet's fields, leaving the cursor in the first", async () => {
    const doc = "#tex"
    const view = editor(
      fakeEngine({
        complete: () => ({
          from: 1,
          options: [{ label: "text", kind: "func", apply: "text(${})" }],
        }),
      }),
      doc,
    )
    await settle()
    focusAt(view, doc.length)

    startCompletion(view)
    await settle()
    await settle()
    acceptCompletion(view)

    expect(view.state.doc.toString()).toBe("#text()")
    expect(view.state.selection.main.head).toBe("#text(".length)
  })
})

/** An engine whose compiles report `red` as an unknown variable. */
function failing(): Engine {
  return fakeEngine({
    diagnostics: (text) => {
      const at = text.indexOf("red")
      return at < 0
        ? []
        : [
            {
              from: at,
              to: at + 3,
              severity: "error",
              message: "unknown variable: `red`",
              hints: ["did you mean `rgb`?"],
            },
          ]
    },
  })
}

describe("diagnostics", () => {
  const broken = "#text(fill: red)[Hi]"

  it("marks a compile error at its location in the source", async () => {
    const view = editor(failing())
    await settle()

    focusAt(view, note.indexOf(broken))
    await settle()

    expect(texts(view, ".cm-lintRange-error")).toEqual(["red"])
  })

  it("flags the line of an error, even while its block is rendered", async () => {
    const view = editor(failing())
    await settle()

    const markers = view.dom.querySelectorAll(".cm-lint-marker-error")
    expect(markers).toHaveLength(1)
    expect(markers[0]?.getAttribute("aria-label")).toBe(
      "unknown variable: `red`",
    )
  })

  it("clears an error once a compile no longer reports it", async () => {
    const view = editor(failing())
    await settle()
    focusAt(view, note.indexOf("red"))

    const at = view.state.doc.toString().indexOf("red")
    view.dispatch({ changes: { from: at, to: at + 3, insert: "blue" } })
    await settle()

    expect(texts(view, ".cm-lintRange-error")).toEqual([])
    expect(view.dom.querySelectorAll(".cm-lint-marker-error")).toHaveLength(0)
  })

  it("marks warnings as warnings", async () => {
    const view = editor(
      fakeEngine({
        diagnostics: () => [
          {
            from: 0,
            to: 7,
            severity: "warning",
            message: "heading is empty",
            hints: [],
          },
        ],
      }),
    )
    await settle()
    focusAt(view, 2)
    await settle()

    expect(texts(view, ".cm-lintRange-warning")).toEqual(["= Title"])
  })
})
