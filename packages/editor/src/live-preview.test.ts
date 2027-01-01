/**
 * The live preview, driven through its public extension on a real
 * CodeMirror view. The engine is a stand-in that renders every top-level
 * block (paragraphs separated by blank lines) as an SVG naming its source,
 * so the tests see which blocks are frames and which show source.
 */
import { EditorSelection } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { CompileResult, Engine, Frame, NoteInput } from "@rocky/engine"
import { afterEach, describe, expect, it } from "vitest"

import {
  livePreview,
  type PreviewMode,
  previewModeEffect,
  recompileEffect,
} from "./index.ts"

const note = ["= Title", "", "First paragraph.", "", "Second paragraph."].join(
  "\n",
)

/** Hash of a block's text, so equal blocks render equal frames. */
function hashOf(text: string): number {
  let hash = 7
  for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return hash
}

/** Renders every block (lines up to a blank line) as a 400x40 frame. */
function render({ text, knownFrames }: NoteInput): CompileResult {
  const known = new Set(knownFrames ?? [])
  const rendered: Frame[] = []
  const block = /[^\n]+(\n[^\n]+)*/g
  for (const match of text.matchAll(block)) {
    const source = match[0]
    const hash = hashOf(source)
    rendered.push({
      from: match.index,
      to: match.index + source.length,
      hash,
      svg: known.has(hash)
        ? null
        : `<svg viewBox="0 0 400 40"><text>${source}</text></svg>`,
      width: 400,
      height: 40,
      xOffset: 0,
      yOffset: 0,
      textTop: 4,
    })
  }
  return { frames: rendered, defs: null, diagnostics: [] }
}

type FakeEngine = Engine & {
  compiles: NoteInput[]
  /** Holds every compile until `release` is called. */
  hold(): void
  release(): void
}

function fakeEngine(): FakeEngine {
  const compiles: NoteInput[] = []
  let held: (() => void)[] | null = null

  return {
    compiles,
    hold() {
      held = []
    },
    release() {
      const waiting = held ?? []
      held = null
      for (const resume of waiting) resume()
    },
    compile(input) {
      const snapshot = { ...input, knownFrames: [...(input.knownFrames ?? [])] }
      compiles.push(snapshot)
      if (!held) return Promise.resolve(render(snapshot))
      const queue = held
      return new Promise((resolve) =>
        queue.push(() => resolve(render(snapshot))),
      )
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

const views: EditorView[] = []

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.remove()
    view.destroy()
  }
})

function editor(
  engine: Engine,
  doc = note,
  mode: PreviewMode = "live",
): EditorView {
  const parent = document.createElement("div")
  document.body.append(parent)
  const view = new EditorView({
    doc,
    parent,
    extensions: livePreview({ engine, path: "Note.typ", mode }),
  })
  views.push(view)
  return view
}

/** The source text of every block shown as a frame, in document order. */
function frames(view: EditorView): string[] {
  return [...view.contentDOM.querySelectorAll("[data-typst-frame]")].map(
    (frame) => frame.textContent ?? "",
  )
}

function frameFor(view: EditorView, text: string): Element | undefined {
  return [...view.contentDOM.querySelectorAll("[data-typst-frame]")].find(
    (frame) => frame.textContent === text,
  )
}

function lineContaining(view: EditorView, text: string): HTMLElement {
  const line = [
    ...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"),
  ].find((candidate) => candidate.textContent === text)
  if (!line) throw new Error(`No source line reads "${text}"`)
  return line
}

/**
 * Waits for pending compiles and the view updates they dispatch. CodeMirror
 * measures in animation frames, which jsdom runs about every 16ms.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 20))
}

/**
 * Types `text` at the cursor and leaves the cursor after it. The position is
 * taken from the editor state; jsdom's DOM selection is not trusted.
 */
let caret = 0
function type(view: EditorView, text: string): void {
  view.dispatch({
    changes: { from: caret, insert: text },
    selection: EditorSelection.cursor(caret + text.length),
  })
  caret += text.length
}

function focusAt(view: EditorView, pos: number): void {
  caret = pos
  if (!view.hasFocus) view.focus()
  view.dispatch({ selection: EditorSelection.cursor(pos) })
}

describe("live preview", () => {
  it("shows every top-level block as a rendered frame", async () => {
    const view = editor(fakeEngine())
    await settle()

    expect(frames(view)).toEqual([
      "= Title",
      "First paragraph.",
      "Second paragraph.",
    ])
  })

  it("shows the source of the block under the cursor", async () => {
    const view = editor(fakeEngine())
    await settle()

    focusAt(view, note.indexOf("First") + 3)
    await settle()

    expect(frames(view)).toEqual(["= Title", "Second paragraph."])
    expect(view.contentDOM.textContent).toContain("First paragraph.")
  })

  it("keeps the frame's height while its block shows source", async () => {
    const view = editor(fakeEngine())
    await settle()

    focusAt(view, note.indexOf("Second"))
    await settle()

    // The stand-in frames are 40px tall with their first line box 4px down.
    const line = lineContaining(view, "Second paragraph.")
    expect(line.style.paddingTop).toBe("4px")
    expect(line.style.minHeight).toBe("40px")
  })

  it("does not redraw unchanged frames while typing", async () => {
    const engine = fakeEngine()
    const view = editor(engine)
    await settle()
    const untouched = frameFor(view, "Second paragraph.")

    focusAt(view, note.indexOf("First") + 5)
    type(view, " new")
    type(view, "er")
    await settle()

    expect(frameFor(view, "Second paragraph.")).toBe(untouched)
    // The engine was told it need not send that frame's SVG again.
    expect(engine.compiles.at(-1)?.knownFrames).toContain(
      hashOf("Second paragraph."),
    )
  })

  it("compiles edits made during a compile once it ends, and drops the stale result", async () => {
    const engine = fakeEngine()
    const view = editor(engine)
    await settle()

    engine.hold()
    focusAt(view, note.indexOf("Second"))
    type(view, "A ")
    await settle()
    type(view, "B ")
    await settle()
    expect(engine.compiles).toHaveLength(2)

    engine.release()
    await settle()
    engine.release()
    await settle()

    expect(engine.compiles.map(({ text }) => text.split("\n").at(-1))).toEqual([
      "Second paragraph.",
      "A Second paragraph.",
      "A B Second paragraph.",
    ])
    view.contentDOM.blur()
    await settle()
    expect(frames(view)).toContain("A B Second paragraph.")
  })

  it("keeps a block open while typing at its start or end, before the next compile", async () => {
    const engine = fakeEngine()
    const view = editor(engine)
    await settle()
    engine.hold()

    focusAt(view, note.indexOf("First paragraph.") + "First paragraph.".length)
    type(view, " More")
    await settle()
    expect(frames(view)).toEqual(["= Title", "Second paragraph."])

    focusAt(view, view.state.doc.toString().indexOf("Second"))
    type(view, "Then ")
    await settle()
    expect(frames(view)).toEqual(["= Title", "First paragraph."])
  })

  it("compiles again on request, for example after a theme change", async () => {
    const engine = fakeEngine()
    const view = editor(engine)
    await settle()

    view.dispatch({ effects: recompileEffect.of(null) })
    await settle()

    expect(engine.compiles).toHaveLength(2)
  })
})

describe("preview modes", () => {
  it("source mode shows only source and does not compile", async () => {
    const engine = fakeEngine()
    const view = editor(engine, note, "source")
    await settle()

    expect(frames(view)).toEqual([])
    expect(view.contentDOM.textContent).toContain("First paragraph.")
    expect(engine.compiles).toHaveLength(0)
    expect(view.state.facet(EditorView.editable)).toBe(true)
  })

  it("leaving source mode renders the text as it is now", async () => {
    const view = editor(fakeEngine(), note, "source")
    await settle()

    focusAt(view, 0)
    type(view, "Hello ")
    view.dispatch({ effects: previewModeEffect.of("live") })
    view.contentDOM.blur()
    await settle()

    expect(frames(view)).toEqual([
      "Hello = Title",
      "First paragraph.",
      "Second paragraph.",
    ])
  })

  it("read mode renders every block and cannot be edited", async () => {
    const view = editor(fakeEngine(), note, "read")
    await settle()

    const frame = frameFor(view, "First paragraph.")
    frame?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
    await settle()

    expect(frames(view)).toEqual([
      "= Title",
      "First paragraph.",
      "Second paragraph.",
    ])
    expect(view.state.facet(EditorView.editable)).toBe(false)
    expect(view.state.readOnly).toBe(true)
  })

  it("switches an open note from live preview to source and back", async () => {
    const view = editor(fakeEngine())
    await settle()

    view.dispatch({ effects: previewModeEffect.of("source") })
    await settle()
    expect(frames(view)).toEqual([])

    view.dispatch({ effects: previewModeEffect.of("live") })
    await settle()
    expect(frames(view)).toHaveLength(3)
  })
})

/** Puts a finger (or the mouse) down in the editor. */
function press(view: EditorView, pointerType: "touch" | "mouse"): void {
  view.contentDOM.dispatchEvent(
    new PointerEvent("pointerdown", { pointerType, bubbles: true }),
  )
}

function select(view: EditorView, from: number, to: number): void {
  if (!view.hasFocus) view.focus()
  view.dispatch({ selection: EditorSelection.range(from, to) })
}

describe("touch selection", () => {
  const blocks = [
    "= Title",
    "Ant ant.",
    "Bee bee.",
    "Cat cat.",
    "Dog dog.",
  ].join("\n\n")
  // The second "bee": a word inside a block, as a long press selects.
  const bee = blocks.indexOf("bee.")

  it("opens the blocks on either side of a touch selection, so its handles can be dragged into them", async () => {
    const view = editor(fakeEngine(), blocks)
    await settle()

    press(view, "touch")
    select(view, bee, bee + 3)
    await settle()

    expect(frames(view)).toEqual(["= Title", "Dog dog."])
  })

  it("opens only the selected block for a mouse selection", async () => {
    const view = editor(fakeEngine(), blocks)
    await settle()

    press(view, "mouse")
    select(view, bee, bee + 3)
    await settle()

    expect(frames(view)).toEqual([
      "= Title",
      "Ant ant.",
      "Cat cat.",
      "Dog dog.",
    ])
  })

  it("opens only the block under a touch caret", async () => {
    const view = editor(fakeEngine(), blocks)
    await settle()

    press(view, "touch")
    select(view, bee, bee)
    await settle()

    expect(frames(view)).toEqual([
      "= Title",
      "Ant ant.",
      "Cat cat.",
      "Dog dog.",
    ])
  })
})
