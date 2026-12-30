import { EditorView } from "@codemirror/view"

/** A place in the text, and where a scroller shows it. */
export type ScrollAnchor = {
  pos: number
  /** How far below the scroller's top it is. */
  offset: number
  /** The text's length then, as an edit of the header moves the place. */
  length: number
}

/** How long a change of mode may keep moving the text (frames landing). */
const SETTLE_MS = 1500

/**
 * What `scroller` shows first of the editor's text. While that is the note's
 * header, which ends at `headerEnd`, or what is above the text, it is where the
 * text after the header starts: modes show the header in their own way. At the
 * top of the page there is no place to keep.
 */
export function readScrollAnchor(
  view: EditorView,
  scroller: HTMLElement,
  headerEnd?: number,
): ScrollAnchor | undefined {
  const { length } = view.state.doc
  const above = scroller.getBoundingClientRect().top - view.documentTop
  const start = headerEnd === undefined ? 0 : Math.min(headerEnd + 1, length)
  const offset = view.lineBlockAt(start).top - above
  if (offset >= 0)
    return scroller.scrollTop > 0 ? { pos: start, offset, length } : undefined
  const block = view.lineBlockAtHeight(above)
  // A rendered frame is one block over many lines: take the line at the same
  // share of its height.
  const share = block.height
    ? Math.min(Math.max((above - block.top) / block.height, 0), 1)
    : 0
  const pos = Math.round(block.from + share * (block.to - block.from))
  return { pos, offset: 0, length }
}

/** Scrolls so that the anchored text is where it was again. */
function restore(
  view: EditorView,
  scroller: HTMLElement,
  anchor: ScrollAnchor,
) {
  const { length } = view.state.doc
  const moved = anchor.pos + length - anchor.length
  const pos = Math.min(Math.max(moved, 0), length)
  const block = view.lineBlockAt(pos)
  const share =
    block.to > block.from ? (pos - block.from) / (block.to - block.from) : 0
  const top = view.documentTop + block.top + share * block.height
  const delta = top - scroller.getBoundingClientRect().top - anchor.offset
  if (Math.abs(delta) >= 1) scroller.scrollTop += delta
}

/**
 * Keeps the anchored text in its place while the editor changes how it shows it.
 * Heights off screen are estimates and frames land late, so it holds on for a
 * moment, and lets go as soon as the user does anything. Returns a function
 * that lets go now.
 */
export function holdScrollAnchor(
  view: EditorView,
  scroller: HTMLElement,
  anchor: ScrollAnchor,
): () => void {
  return hold(scroller, () => restore(view, scroller, anchor))
}

/** What keeps each scroller's place now: there is only ever one place. */
const held = new WeakMap<HTMLElement, () => void>()

/** Runs `keep` each frame for a moment, or until the user does anything. */
function hold(scroller: HTMLElement, keep: () => void): () => void {
  held.get(scroller)?.()
  const end = performance.now() + SETTLE_MS
  let frame = 0
  const release = () => {
    cancelAnimationFrame(frame)
    for (const type of INPUTS) scroller.removeEventListener(type, release, true)
  }
  const step = () => {
    keep()
    if (performance.now() < end) frame = requestAnimationFrame(step)
    else release()
  }
  for (const type of INPUTS) {
    scroller.addEventListener(type, release, { capture: true, passive: true })
  }
  held.set(scroller, release)
  step()
  return release
}

function scrollerOf(view: EditorView): HTMLElement | null {
  return view.dom.closest<HTMLElement>("[data-note-scroller]")
}

/** Lets the note be scrolled somewhere else than the place it is kept at. */
export function releaseScroll(view: EditorView): void {
  const scroller = scrollerOf(view)
  if (scroller) held.get(scroller)?.()
}

/**
 * Scrolls the text at `pos` to the middle, and there again whenever what loads
 * above it (embeds, images, rendered frames) pushes it out of sight.
 */
export function holdInView(view: EditorView, pos: number): void {
  releaseScroll(view)
  const show = () =>
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) })
  show()
  const scroller = scrollerOf(view)
  if (!scroller) return
  hold(scroller, () => {
    if (!view.dom.isConnected || pos > view.state.doc.length) return
    const place = view.coordsAtPos(pos)
    const { top, bottom } = scroller.getBoundingClientRect()
    if (!place || place.top < top || place.bottom > bottom) show()
  })
}

/** Where the caret of an editor was before what changes in this frame. */
type CaretBefore = { head: number; top: number; scrollTop: number }
const caretBefore = new WeakMap<EditorView, CaretBefore>()

/**
 * Runs `change`, which makes something in the text taller or lower, such as an
 * embed that has loaded. The line being written, if it is in view, stays where
 * it is on the screen.
 */
export function keepCaretInPlace(view: EditorView, change: () => void): void {
  const scroller = scrollerOf(view)
  const { head } = view.state.selection.main
  if (scroller && view.hasFocus && !caretBefore.has(view)) {
    const caret = view.coordsAtPos(head)
    const { top, bottom } = scroller.getBoundingClientRect()
    if (caret && caret.top >= top && caret.bottom <= bottom)
      caretBefore.set(view, {
        head,
        top: caret.top,
        scrollTop: scroller.scrollTop,
      })
  }
  change()
  view.requestMeasure({
    key: caretBefore,
    read: () => {
      // What it is scrolled by until now, the user did.
      const before = caretBefore.get(view)
      if (!before || !scroller) return
      before.top -= scroller.scrollTop - before.scrollTop
      before.scrollTop = scroller.scrollTop
    },
  })
  // After the editor has measured, and moved the text for what is above it.
  requestAnimationFrame(() => {
    const before = caretBefore.get(view)
    caretBefore.delete(view)
    if (!before || !scroller || !view.dom.isConnected) return
    if (view.state.selection.main.head !== before.head) return
    const now = view.coordsAtPos(before.head)
    const moved = (now?.top ?? before.top) - before.top
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved
  })
}

const INPUTS = ["wheel", "pointerdown", "touchstart", "keydown"] as const
