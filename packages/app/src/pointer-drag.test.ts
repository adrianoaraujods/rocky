import { fireEvent } from "@testing-library/react"
import type { PointerEvent as ReactPointerEvent } from "react"
import { afterEach, expect, it, vi } from "vitest"

import { watchPress } from "./pointer-drag.ts"

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

const POINTER = { pointerId: 1, isPrimary: true, pointerType: "mouse" }

/** A button that can be dragged, and the clicks it got. */
function dragged() {
  const button = document.body.appendChild(document.createElement("button"))
  const clicks = vi.fn<() => void>()
  button.addEventListener("click", clicks)
  button.addEventListener("pointerdown", (event) => {
    watchPress(
      event as unknown as ReactPointerEvent<HTMLElement>,
      {
        begin: () => true,
        move: () => true,
        tick: () => true,
        end: () => {},
        drop: () => {},
      },
      () => {},
    )
  })
  return {
    clicks,
    drag() {
      const at = { ...POINTER, button: 0, buttons: 1, clientY: 0 }
      fireEvent.pointerDown(button, { ...at, clientX: 0 })
      fireEvent.pointerMove(button, { ...at, clientX: 20 })
    },
    release() {
      fireEvent.pointerUp(button, { ...POINTER, button: 0, clientX: 20 })
      fireEvent.click(button)
    },
  }
}

it("a drag right after another does not click what was dragged either", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const { clicks, drag, release } = dragged()
  drag()
  release()
  drag()
  // What the first one left for later comes while the second goes on.
  vi.runAllTimers()
  release()
  expect(clicks).not.toHaveBeenCalled()

  vi.runAllTimers()
  release()
  expect(clicks).toHaveBeenCalledOnce()
})
