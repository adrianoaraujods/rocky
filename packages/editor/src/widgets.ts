// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.
//
// Typbase compiled synchronously on the main thread inside the view plugin's
// update. Rocky's engine runs in a Web Worker (ADR-0015), so a compile here is
// a request: the result arrives later and is applied with a state effect, and a
// result for a document that changed in the meantime is dropped.
//
// Rocky adds preview modes: the same editor shows live preview, source only,
// or a read-only render of every block. Outside source mode, a note's
// properties header is hidden (the host shows it as a panel, ADR-0020).

import {
  EditorSelection,
  EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
} from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view"
import type { Engine } from "@rocky/engine"

import { hostDiagnostics, showDiagnostics } from "./diagnostics.ts"
import {
  frameActiveDecorations,
  frameIsInactive,
  type OpenFrame,
  type RenderedFrame,
  SharedDefs,
  TypstWidget,
} from "./frames.ts"
import { external } from "./external.ts"
import { guardHiddenHeader } from "./hidden-header.ts"
import { heldOpenEffect } from "./held-open.ts"
import { propertiesHeaderEnd, propertiesHeaderField } from "./properties.ts"

/** What the live preview knows about the note's last compile. */
type Preview = {
  /** Frames of the last applied compile, mapped through later edits. */
  frames: RenderedFrame[]
  /** Whether the editor has focus. An unfocused editor shows every frame. */
  focused: boolean
  /** Whether a menu holds the blocks open while it has the focus. */
  held: boolean
  /** Measured source line heights of the open blocks, by line start. */
  lineHeights: ReadonlyMap<number, number>
}

const setFrames = StateEffect.define<RenderedFrame[]>()
const setFocused = StateEffect.define<boolean>()
const setLineHeights = StateEffect.define<ReadonlyMap<number, number>>()

/**
 * Dispatch this to compile again although the note did not change, for
 * example after the engine's theme changed.
 */
export const recompileEffect = StateEffect.define<null>()

/**
 * How the editor shows the note:
 * - `live`: every block rendered except the one under the cursor;
 * - `source`: source only, nothing compiled;
 * - `read`: every block rendered, and the note cannot be edited.
 */
export type PreviewMode = "live" | "source" | "read"

/** Dispatch this to switch the editor's preview mode. */
export const previewModeEffect = StateEffect.define<PreviewMode>()

const modeField = StateField.define<PreviewMode>({
  create: () => "live",
  update(mode, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(previewModeEffect)) mode = effect.value
    return mode
  },
  provide: (field) => [
    EditorView.editable.compute(
      [field],
      (state) => state.field(field) !== "read",
    ),
    EditorState.readOnly.compute(
      [field],
      (state) => state.field(field) === "read",
    ),
  ],
})

const previewField = StateField.define<Preview>({
  create: () => ({
    frames: [],
    focused: false,
    held: false,
    lineHeights: new Map(),
  }),
  update(preview, transaction) {
    let { frames, focused, held, lineHeights } = preview

    if (transaction.docChanged) {
      const { changes } = transaction
      // Until the next compile lands, frames follow their source. Text typed
      // at either edge of a block belongs to it, so the block stays open while
      // the cursor is there. A frame whose whole source was deleted goes away.
      frames = frames.flatMap((frame) => {
        const from = changes.mapPos(frame.from, -1)
        const to = changes.mapPos(frame.to, 1)
        return to <= from ? [] : [{ ...frame, from, to }]
      })
      const shifted = new Map<number, number>()
      for (const [from, height] of lineHeights)
        shifted.set(changes.mapPos(from, -1), height)
      lineHeights = shifted
    }

    for (const effect of transaction.effects) {
      if (effect.is(setFrames)) frames = effect.value
      else if (effect.is(setFocused)) focused = held || effect.value
      else if (effect.is(heldOpenEffect)) ({ held, focused } = effect.value)
      else if (effect.is(setLineHeights)) lineHeights = effect.value
    }

    return frames === preview.frames &&
      focused === preview.focused &&
      held === preview.held &&
      lineHeights === preview.lineHeights
      ? preview
      : { frames, focused, held, lineHeights }
  },
})

const setTouch = StateEffect.define<boolean>()

/**
 * Rocky: whether the last pointer to go down in the editor was a finger.
 * A touch selection also opens the blocks next to it (see `frameIsInactive`).
 */
const touchField = StateField.define<boolean>({
  create: () => false,
  update(touch, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setTouch)) touch = effect.value
    return touch
  },
})

/**
 * Records whether each pointer that goes down in the editor is a finger.
 * Listens on the editor's root, before CodeMirror and the frames see it.
 */
const pointerTracker = ViewPlugin.fromClass(
  class {
    private readonly view: EditorView
    private readonly listener = (event: PointerEvent) => {
      const touch = event.pointerType === "touch"
      if (this.view.state.field(touchField) !== touch)
        this.view.dispatch({ effects: setTouch.of(touch) })
    }

    constructor(view: EditorView) {
      this.view = view
      view.dom.addEventListener("pointerdown", this.listener, true)
    }

    destroy() {
      this.view.dom.removeEventListener("pointerdown", this.listener, true)
    }
  },
)

/**
 * Rocky: when the window gets shorter while the editor has focus (a
 * virtual keyboard opening), scrolls the caret back into view, as the
 * keyboard may now cover it.
 */
const keepCaretAboveKeyboard = ViewPlugin.fromClass(
  class {
    private readonly view: EditorView
    private height = window.innerHeight
    private readonly listener = () => {
      const shorter = window.innerHeight < this.height
      this.height = window.innerHeight
      if (!shorter || !this.view.hasFocus) return
      this.view.dispatch({
        effects: EditorView.scrollIntoView(this.view.state.selection.main, {
          y: "nearest",
          yMargin: 48,
        }),
      })
    }

    constructor(view: EditorView) {
      this.view = view
      window.addEventListener("resize", this.listener)
    }

    destroy() {
      window.removeEventListener("resize", this.listener)
    }
  },
)

/** True when `pos` is inside a block shown as its rendered frame. */
export function isRendered(state: EditorState, pos: number): boolean {
  const mode = state.field(modeField)
  if (mode === "source") return false
  const { frames } = state.field(previewField)
  // A read-only note shows every frame, as an unfocused editor does.
  const focused = mode === "live" && state.field(previewField).focused
  const open = framesShowingSource(state, frames, focused)
  return frames.some(
    (frame) => frame.from <= pos && pos <= frame.to && !open.has(frame),
  )
}

/**
 * The frames whose blocks show their source: those a selection touches.
 *
 * Rocky: for a selection made by touch, also the frames just before and
 * after each non-empty range. A touch selection handle cannot be dragged
 * into a rendered frame, so the blocks next to the selection show their
 * source to let it grow into them, one block at a time.
 */
function framesShowingSource(
  state: EditorState,
  frames: readonly RenderedFrame[],
  focused: boolean,
): Set<RenderedFrame> {
  const open = new Set(
    frames.filter(
      (frame) => !frameIsInactive(state, focused, frame.from, frame.to),
    ),
  )
  if (!focused || !state.field(touchField)) return open

  for (const range of state.selection.ranges) {
    if (range.empty) continue
    const first = frames.findIndex((frame) => frame.to >= range.from)
    const last = frames.findLastIndex((frame) => frame.from <= range.to)
    if (first < 0 || last < 0) continue
    for (const neighbour of [frames[first - 1], frames[last + 1]])
      if (neighbour) open.add(neighbour)
  }
  return open
}

/** Frames that show their source instead of being drawn as widgets. */
function openFrames(state: EditorState): RenderedFrame[] {
  if (state.field(modeField) !== "live") return []
  const { frames, focused } = state.field(previewField)
  const open = framesShowingSource(state, frames, focused)
  return frames.filter((frame) => open.has(frame))
}

function buildDecorations(state: EditorState, open: OpenFrame): DecorationSet {
  const mode = state.field(modeField)
  if (mode === "source") return Decoration.none
  const { frames, lineHeights } = state.field(previewField)
  // A read-only note shows every frame, as an unfocused editor does.
  const focused = mode === "live" && state.field(previewField).focused
  const showingSource = framesShowingSource(state, frames, focused)
  const decorations: Range<Decoration>[] = []
  let lastEnd = -1

  // The properties header is the host's panel, not source or a frame.
  const header = propertiesHeaderEnd(state)
  if (header !== null) {
    // With no line after it, its own last line is left to write on.
    const block = header < state.doc.length
    decorations.push(Decoration.replace({ block }).range(0, header))
    lastEnd = header
  }

  for (const frame of frames) {
    if (header !== null && frame.from < header) continue
    if (showingSource.has(frame)) {
      decorations.push(...frameActiveDecorations(state, frame, lineHeights))
      continue
    }

    const startLine = state.doc.lineAt(frame.from)
    const endLine = state.doc.lineAt(frame.to)
    const leading = state.doc.sliceString(startLine.from, frame.from)
    const trailing = state.doc.sliceString(frame.to, endLine.to)
    // A frame that owns whole lines replaces them as a block; one that shares
    // a line with other source replaces only its own text.
    const block =
      startLine.number !== endLine.number ||
      (leading.trim() === "" && trailing.trim() === "")
    const from = block ? startLine.from : frame.from
    const to = block ? endLine.to : frame.to
    if (from < lastEnd) continue

    const widget = new TypstWidget(frame, open)
    decorations.push(Decoration.replace({ widget, block }).range(from, to))
    lastEnd = to
  }

  return Decoration.set(decorations, true)
}

/** Source line heights of the blocks open for editing, by line start. */
function measureLineHeights(view: EditorView): Map<number, number> {
  const heights = new Map<number, number>()
  const { doc } = view.state
  for (const frame of openFrames(view.state)) {
    const start = doc.lineAt(frame.from).number
    const end = doc.lineAt(frame.to).number
    // The last line carries the reserved height, so it is never measured.
    for (let number = start; number < end; number++) {
      const line = doc.line(number)
      heights.set(line.from, view.lineBlockAt(line.from).height)
    }
  }
  return heights
}

function sameHeights(
  a: ReadonlyMap<number, number>,
  b: ReadonlyMap<number, number>,
): boolean {
  if (a.size !== b.size) return false
  for (const [from, height] of a)
    if (Math.abs((b.get(from) ?? Number.NaN) - height) > 0.5) return false
  return true
}

/** Width of the editor's text column in CSS pixels. */
function contentWidth(view: EditorView): number {
  const style = getComputedStyle(view.contentDOM)
  const padding =
    (Number.parseFloat(style.paddingLeft) || 0) +
    (Number.parseFloat(style.paddingRight) || 0)
  return Math.max(0, Math.floor(view.contentDOM.clientWidth - padding))
}

export type LivePreviewOptions = {
  /** The Typst engine that compiles the note. */
  engine: Engine
  /** Vault-relative path of the note, such as `Projects/Ideas.typ`. */
  path: string
  /**
   * Called when a compile or highlighting fails, and with `undefined` once a
   * compile succeeds. Without it, errors go to `console.error`.
   */
  onError?: (error: unknown) => void
  /** The mode the editor opens in. Defaults to `live`. */
  mode?: PreviewMode
}

/**
 * Compiles the note whenever it changes and applies the frames. One compile
 * runs at a time; edits made meanwhile are compiled together once it ends.
 */
function compiler({ engine, path, onError }: LivePreviewOptions) {
  return ViewPlugin.fromClass(
    class {
      /** SVG of the frames on screen, by hash, so the engine can skip them. */
      private svgs = new Map<number, string>()
      private readonly defs = new SharedDefs()
      private running = false
      private queued = false
      private width = 0
      private destroyed = false
      private readonly view: EditorView

      constructor(view: EditorView) {
        this.view = view
        this.schedule()
      }

      update(update: ViewUpdate) {
        const recompile = update.transactions.some((transaction) =>
          transaction.effects.some((effect) => effect.is(recompileEffect)),
        )
        const modeChanged =
          update.startState.field(modeField) !== update.state.field(modeField)
        if (update.docChanged || recompile || modeChanged) this.schedule()
        else if (update.geometryChanged) this.schedule(true)

        // Source mode does not compile, so the last compile's diagnostics
        // would go stale: clear them until a compile brings new ones.
        if (modeChanged && update.state.field(modeField) === "source")
          queueMicrotask(() => {
            if (this.destroyed) return
            this.view.dispatch(showDiagnostics(this.view.state, []))
          })

        if (update.focusChanged) {
          const focused = update.view.hasFocus
          queueMicrotask(() => {
            if (this.destroyed) return
            if (this.view.state.field(previewField).focused === focused) return
            this.view.dispatch({ effects: setFocused.of(focused) })
          })
        }

        this.remeasure()
      }

      /**
       * Once open blocks show their source, measures their lines so the last
       * line reserves exactly the rest of the frame's height. Runs in the
       * view's measure pass, before paint.
       */
      private remeasure() {
        this.view.requestMeasure({
          key: this,
          read: (view) => measureLineHeights(view),
          write: (heights, view) => {
            if (
              sameHeights(heights, view.state.field(previewField).lineHeights)
            )
              return
            queueMicrotask(() => {
              if (!this.destroyed)
                view.dispatch({ effects: setLineHeights.of(heights) })
            })
          },
        })
      }

      /**
       * Asks for a compile. `onlyIfResized` compiles only when the text
       * column's width changed since the last compile.
       */
      private schedule(onlyIfResized = false) {
        // Source mode shows no frames; leaving it schedules a compile.
        if (this.view.state.field(modeField) === "source") return
        this.view.requestMeasure({
          read: (view) => contentWidth(view),
          write: (width) => {
            if (onlyIfResized && width === this.width) return
            this.width = width
            if (this.running) this.queued = true
            else void this.compile()
          },
        })
      }

      private async compile() {
        if (this.view.state.field(modeField) === "source") return
        this.running = true
        const doc = this.view.state.doc
        try {
          const result = await engine.compile({
            path,
            text: doc.toString(),
            width: this.width,
            knownFrames: this.svgs.keys(),
          })
          if (!this.destroyed) onError?.(undefined)
          // A result for an older document would put frames at stale
          // positions. The queued compile covers the newer text.
          if (this.destroyed || this.view.state.doc !== doc) return

          const svgs = new Map<number, string>()
          const frames = result.frames.map((frame) => {
            const svg = frame.svg ?? this.svgs.get(frame.hash) ?? ""
            svgs.set(frame.hash, svg)
            return { ...frame, svg }
          })
          this.svgs = svgs
          this.defs.install(result.defs)
          // Diagnostics that land after a switch to source mode are stale.
          const diagnostics =
            this.view.state.field(modeField) === "source"
              ? []
              : result.diagnostics
          this.view.dispatch(
            { effects: setFrames.of(frames) },
            showDiagnostics(this.view.state, diagnostics),
          )
        } catch (error) {
          if (!this.destroyed) (onError ?? console.error)(error)
        } finally {
          this.running = false
          if (this.queued && !this.destroyed) {
            this.queued = false
            void this.compile()
          }
        }
      }

      destroy() {
        this.destroyed = true
        this.defs.destroy()
      }
    },
  )
}

/**
 * Puts the caret at the end of a clicked frame's source. The frame is found by
 * where its DOM sits: the editor block at that height, and among the frames
 * there (several inline frames can share a line), the one with its hash.
 */
const openFrame: OpenFrame = (view, dom, hash, touch) => {
  if (view.state.field(modeField) !== "live") return
  const { top, bottom } = dom.getBoundingClientRect()
  const block = view.lineBlockAtHeight((top + bottom) / 2 - view.documentTop)
  const here = view.state
    .field(previewField)
    .frames.filter((frame) => frame.from <= block.to && frame.to >= block.from)
  const frame = here.find((candidate) => candidate.hash === hash) ?? here[0]
  if (!frame) return

  view.focus()
  view.dispatch({
    selection: { anchor: frame.to },
    effects: [setFocused.of(true), setTouch.of(touch !== undefined)],
  })
  if (!touch) return

  // Rocky: the block now shows its source at the frame's place, so the
  // source under the finger is close to what it touched in the frame.
  const pos = view.posAtCoords({ x: touch.x, y: touch.y })
  if (pos === null) return
  const at = Math.min(Math.max(pos, frame.from), frame.to)
  const word = touch.selectWord ? view.state.wordAt(at) : null
  view.dispatch({
    selection: word
      ? EditorSelection.range(word.from, word.to)
      : EditorSelection.cursor(at),
  })
}

/**
 * Outside source mode the properties header is hidden, so the caret and
 * edits stay out of it.
 */
const headerGuard = guardHiddenHeader({
  end: (state) =>
    state.field(modeField) === "source" ? null : propertiesHeaderEnd(state),
  // A rename that updates a link in the properties changes the file. And nobody
  // writes in read mode: a change there is the host's, which mirrors the source
  // beside it.
  fromOutside: (transaction) =>
    transaction.annotation(external) === true ||
    transaction.startState.field(modeField) === "read",
})

/**
 * Live preview: every top-level block of the note is shown as its rendered
 * Typst frame, except the block under the cursor, which shows its source at
 * the frame's height.
 */
export function livePreviewFrames(options: LivePreviewOptions): Extension {
  return [
    modeField.init(() => options.mode ?? "live"),
    previewField,
    touchField,
    pointerTracker,
    keepCaretAboveKeyboard,
    propertiesHeaderField,
    headerGuard,
    hostDiagnostics,
    EditorView.decorations.compute(
      [modeField, previewField, touchField, propertiesHeaderField, "selection"],
      (state) => buildDecorations(state, openFrame),
    ),
    compiler(options),
  ]
}
