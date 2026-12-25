import { EditorView } from "@codemirror/view"

/** The place in the text at the top of what a scroller shows. */
export type ScrollAnchor = { pos: number }

/** How long a change of mode may keep moving the text (frames landing). */
const SETTLE_MS = 1500

/**
 * What `scroller` shows first of the editor's text, or undefined while the
 * text's own start is still in view, when there is no place to keep.
 */
export function readScrollAnchor(
  view: EditorView,
  scroller: HTMLElement,
): ScrollAnchor | undefined {
  const above = scroller.getBoundingClientRect().top - view.documentTop
  if (above <= 0) return undefined
  const block = view.lineBlockAtHeight(above)
  // A rendered frame is one block over many lines: take the line at the same
  // share of its height.
  const share = block.height
    ? Math.min(Math.max((above - block.top) / block.height, 0), 1)
    : 0
  return { pos: Math.round(block.from + share * (block.to - block.from)) }
}

/** Scrolls so that the anchored text is first again. */
function restore(
  view: EditorView,
  scroller: HTMLElement,
  { pos }: ScrollAnchor,
) {
  const block = view.lineBlockAt(Math.min(pos, view.state.doc.length))
  const share =
    block.to > block.from ? (pos - block.from) / (block.to - block.from) : 0
  const top = view.documentTop + block.top + share * block.height
  const delta = top - scroller.getBoundingClientRect().top
  if (Math.abs(delta) >= 1) scroller.scrollTop += delta
}

/**
 * Keeps the anchored text first while the editor changes how it shows it.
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

const INPUTS = ["wheel", "pointerdown", "touchstart", "keydown"] as const
