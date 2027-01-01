import type { EditorView } from "@codemirror/view"
import { afterEach, expect, it, vi } from "vitest"

import {
  holdScrollAnchor,
  keepCaretInPlace,
  readScrollAnchor,
} from "./scroll-anchor.ts"

afterEach(() => vi.useRealTimers())

/** An editor of 10 blocks of 100 characters, each `height` tall, in a scroller at the top of the window. */
function layout(height: number) {
  const scroller = document.createElement("div")
  let scrollTop = 0
  Object.defineProperty(scroller, "scrollTop", {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value
    },
  })
  const state = { height }
  const block = (index: number) => ({
    from: index * 100,
    to: index * 100 + 99,
    top: index * state.height,
    height: state.height,
  })
  const view = {
    get documentTop() {
      return -scrollTop
    },
    state: { doc: { length: 999 } },
    lineBlockAtHeight: (y: number) => block(Math.floor(y / state.height)),
    lineBlockAt: (pos: number) => block(Math.floor(pos / 100)),
  } as unknown as EditorView
  return { scroller, view, state }
}

it("has no place to keep while the start of the text is in view", () => {
  const { scroller, view } = layout(50)
  expect(readScrollAnchor(view, scroller)).toBeUndefined()
})

it("keeps the same text first when heights change, now and as they settle", () => {
  vi.useFakeTimers()
  const { scroller, view, state } = layout(50)
  scroller.scrollTop = 200
  const anchor = readScrollAnchor(view, scroller)!
  expect(anchor.pos).toBe(400)

  state.height = 80
  holdScrollAnchor(view, scroller, anchor)
  expect(scroller.scrollTop).toBe(320)

  // Frames land later and are taller still.
  state.height = 120
  vi.advanceTimersByTime(50)
  expect(scroller.scrollTop).toBe(480)
})

it("keeps where the text starts under a panel that goes, and follows an edit above it", () => {
  const { scroller, view } = layout(50)
  let panel = 300
  Object.defineProperty(view, "documentTop", {
    get: () => panel - scroller.scrollTop,
  })
  // At the top of the page there is nothing to keep.
  expect(readScrollAnchor(view, scroller, 99)).toBeUndefined()

  // The header is the first block; the text after it starts 150 down.
  scroller.scrollTop = 200
  const anchor = readScrollAnchor(view, scroller, 99)!
  panel = 0
  // The header gets four blocks longer meanwhile.
  Object.assign(view.state, { doc: { length: 1399 } })
  holdScrollAnchor(view, scroller, anchor)()
  expect(scroller.scrollTop).toBe(5 * 50 - 150)
})

it("lets go as soon as the user scrolls, and after a moment", () => {
  vi.useFakeTimers()
  for (const letGo of [
    (scroller: HTMLElement) => scroller.dispatchEvent(new Event("wheel")),
    () => vi.advanceTimersByTime(5000),
  ]) {
    const { scroller, view, state } = layout(50)
    scroller.scrollTop = 200
    holdScrollAnchor(view, scroller, readScrollAnchor(view, scroller)!)
    letGo(scroller)
    scroller.scrollTop = 10
    state.height = 90
    vi.advanceTimersByTime(100)
    expect(scroller.scrollTop).toBe(10)
  }
})

it("keeps the caret where it was as text above it grows, and what the user scrolled", () => {
  vi.useFakeTimers()
  const { scroller, view } = layout(50)
  let caret = 400
  let read: (() => void) | undefined
  scroller.dataset.noteScroller = ""
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 100, 600)
  const dom = scroller.appendChild(document.createElement("div"))
  document.body.append(scroller)
  const editor = Object.assign(view, {
    dom,
    hasFocus: true,
    coordsAtPos: () => {
      const top = caret - scroller.scrollTop
      return { top, bottom: top + 20 }
    },
    requestMeasure: (request: { read: () => void }) => {
      read = request.read
    },
  })
  Object.assign(view.state, { selection: { main: { head: 5 } } })

  // Two embeds in one frame, in which the user scrolls 30 pixels too.
  for (const grown of [100, 40])
    keepCaretInPlace(editor, () => {
      caret += grown
    })
  scroller.scrollTop = 30
  read?.()
  vi.advanceTimersByTime(50)
  expect(scroller.scrollTop).toBe(170)

  // Out of view, it is not brought back.
  scroller.scrollTop = 2000
  keepCaretInPlace(editor, () => {
    caret += 100
  })
  read?.()
  vi.advanceTimersByTime(50)
  expect(scroller.scrollTop).toBe(2000)
  scroller.remove()
})
