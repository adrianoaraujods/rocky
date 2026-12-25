import { EditorView } from "@codemirror/view"
import { cleanup, render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { NoteScroller } from "./note-scroller.tsx"

let resized: () => void = vi.fn<() => void>()
let height = 0

beforeEach(() => {
  height = 600
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    () => height,
  )
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe() {}
      disconnect() {}
    },
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** A note whose cursor is drawn `caretTop` pixels down, in a 600px panel. */
function open(caretTop: number) {
  const editor = new EditorView({ doc: "Some words" })
  vi.spyOn(editor, "hasFocus", "get").mockReturnValue(true)
  vi.spyOn(editor, "coordsAtPos").mockReturnValue({
    left: 0,
    right: 0,
    top: caretTop,
    bottom: caretTop + 20,
  })
  // jsdom lays nothing out, so a real scroll has nothing to measure.
  const dispatch = vi.spyOn(editor, "dispatch").mockImplementation(() => {})
  render(
    <NoteScroller view={{ current: editor }}>
      <p>Note</p>
    </NoteScroller>,
  )
  return dispatch
}

function shrinkTo(next: number) {
  height = next
  resized()
}

describe("a note whose panel gets shorter", () => {
  it("scrolls to the line being written once the panel no longer shows it", () => {
    const dispatch = open(500)
    shrinkTo(550)
    expect(dispatch).not.toHaveBeenCalled()
    shrinkTo(300)
    expect(dispatch).toHaveBeenCalledOnce()
  })

  it("stays where the user scrolled when the cursor was already out of view", () => {
    const dispatch = open(900)
    shrinkTo(300)
    expect(dispatch).not.toHaveBeenCalled()
  })
})
