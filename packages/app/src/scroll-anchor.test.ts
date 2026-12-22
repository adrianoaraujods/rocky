import type { EditorView } from "@codemirror/view"
import { afterEach, expect, it, vi } from "vitest"

import { holdScrollAnchor, readScrollAnchor } from "./scroll-anchor.ts"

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
