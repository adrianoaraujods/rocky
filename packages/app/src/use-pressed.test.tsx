import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { heldChanges, useHeldWhilePressed } from "./use-pressed.ts"

afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

function Shown({ value }: { value: string }) {
  return <p>{useHeldWhilePressed(value)}</p>
}

/** Presses, then has another value come in. */
function setup(press: PointerEventInit = {}) {
  vi.useFakeTimers()
  const { rerender } = render(<Shown value="before" />)
  fireEvent.pointerDown(document.body, { button: 0, buttons: 1, ...press })
  rerender(<Shown value="after" />)
}
const shown = () => screen.getByRole("paragraph").textContent

describe("useHeldWhilePressed", () => {
  it("follows the value without a press", () => {
    const { rerender } = render(<Shown value="before" />)
    rerender(<Shown value="after" />)
    expect(shown()).toBe("after")
  })

  it("lets go once the click was handled", () => {
    setup()
    expect(shown()).toBe("before")
    fireEvent.pointerUp(document.body)
    expect(shown()).toBe("before")
    fireEvent.click(document.body)
    expect(shown()).toBe("after")
  })

  it("lets go after a release that makes no click", () => {
    setup()
    fireEvent.pointerUp(document.body)
    act(() => vi.runAllTimers())
    expect(shown()).toBe("after")
  })

  it.each([
    ["a drag starts", () => fireEvent.dragStart(document.body)],
    ["the press is taken away", () => fireEvent.pointerCancel(document.body)],
    ["the window loses the focus", () => fireEvent.blur(window)],
    // Moving the window by its title bar swallows the release.
    [
      "the pointer moves with no button down",
      () => fireEvent.pointerMove(document.body, { buttons: 0 }),
    ],
  ])("lets go when %s", (_, happen) => {
    setup()
    happen()
    expect(shown()).toBe("after")
  })

  it("ignores the buttons that do not click", () => {
    setup({ button: 2, buttons: 2 })
    expect(shown()).toBe("after")
  })
})

describe("heldChanges", () => {
  it("runs each after the click, also when one before it fails", async () => {
    const changes = heldChanges()
    fireEvent.pointerDown(document.body, { button: 0, buttons: 1 })
    const failing = changes.run(() => {
      throw new Error("broken")
    })
    const next = vi.fn<() => void>()
    const ran = changes.run(next)
    expect(next).not.toHaveBeenCalled()

    fireEvent.click(document.body)
    expect(next).toHaveBeenCalledOnce()
    await expect(failing).rejects.toThrow("broken")
    await ran
    changes.stop()
  })
})
