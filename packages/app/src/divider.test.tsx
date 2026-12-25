import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { Divider, type DividerProps } from "./divider.tsx"

afterEach(cleanup)

function setup(props: Partial<DividerProps> = {}) {
  const calls = {
    preview: vi.fn<DividerProps["preview"]>(),
    onResize: vi.fn<DividerProps["onResize"]>(),
    onReset: vi.fn<DividerProps["onReset"]>(),
  }
  const view = render(
    <Divider
      label="Resize left sidebar"
      axis="x"
      direction={1}
      watch={() => null}
      measure={() => ({ size: 300, min: 180, max: 400 })}
      {...calls}
      {...props}
    />,
  )
  return {
    ...calls,
    ...view,
    line: screen.getByRole("separator", { name: "Resize left sidebar" }),
  }
}

const at = (clientX: number, more = {}) => ({
  pointerId: 1,
  isPrimary: true,
  button: 0,
  buttons: 1,
  clientX,
  clientY: 0,
  ...more,
})

describe("a divider's semantics", () => {
  it("is a focusable separator with its size and limits", () => {
    const { line } = setup()
    expect(line.tabIndex).toBe(0)
    expect(line.getAttribute("aria-orientation")).toBe("vertical")
    expect(line.getAttribute("aria-valuenow")).toBe("300")
    expect(line.getAttribute("aria-valuemin")).toBe("180")
    expect(line.getAttribute("aria-valuemax")).toBe("400")
  })

  it("is a horizontal line when it changes heights", () => {
    const { line } = setup({ axis: "y" })
    expect(line.getAttribute("aria-orientation")).toBe("horizontal")
  })
})

describe("dragging a divider", () => {
  it("draws every move and keeps the size once, on release", () => {
    const { line, preview, onResize } = setup()
    fireEvent.pointerDown(line, at(300))
    fireEvent.pointerMove(line, at(320))
    fireEvent.pointerMove(line, at(350))
    expect(preview.mock.calls).toEqual([[320], [350]])
    expect(line.getAttribute("aria-valuenow")).toBe("350")
    expect(onResize).not.toHaveBeenCalled()

    fireEvent.pointerUp(line, at(350, { buttons: 0 }))
    expect(onResize.mock.calls).toEqual([[350]])
  })

  it("stops at the limits and picks the pointer up where it left it", () => {
    const { line, preview } = setup()
    fireEvent.pointerDown(line, at(300))
    fireEvent.pointerMove(line, at(900))
    fireEvent.pointerMove(line, at(700))
    fireEvent.pointerMove(line, at(390))
    expect(preview.mock.calls).toEqual([[400], [390]])
  })

  it("grows an area after the line as the pointer moves back", () => {
    const { line, preview } = setup({ direction: -1 })
    fireEvent.pointerDown(line, at(900))
    fireEvent.pointerMove(line, at(870))
    expect(preview).toHaveBeenLastCalledWith(330)
  })

  it.each([
    ["Escape", (line: Element) => fireEvent.keyDown(line, { key: "Escape" })],
    [
      "a cancelled pointer",
      (line: Element) => fireEvent.pointerCancel(line, at(350)),
    ],
  ])("gives up on %s and draws the kept size", (_, cancel) => {
    const { line, preview, onResize } = setup()
    fireEvent.pointerDown(line, at(300))
    fireEvent.pointerMove(line, at(350))
    cancel(line)
    expect(preview).toHaveBeenLastCalledWith(undefined)
    fireEvent.pointerMove(line, at(380))
    fireEvent.pointerUp(line, at(380))
    expect(preview).toHaveBeenLastCalledWith(undefined)
    expect(onResize).not.toHaveBeenCalled()
  })

  it("puts the kept size back when it goes away mid-drag", () => {
    const { line, preview, onResize, unmount } = setup()
    fireEvent.pointerDown(line, at(300))
    fireEvent.pointerMove(line, at(350))
    unmount()
    expect(preview).toHaveBeenLastCalledWith(undefined)
    expect(onResize).not.toHaveBeenCalled()
  })

  it("ignores other buttons, other fingers and clicks that do not move", () => {
    const { line, preview, onResize } = setup()
    fireEvent.pointerDown(line, at(300, { button: 2 }))
    fireEvent.pointerMove(line, at(350))
    fireEvent.pointerDown(line, at(300))
    fireEvent.pointerMove(line, at(350, { pointerId: 2, isPrimary: false }))
    fireEvent.pointerUp(line, at(300, { buttons: 0 }))
    expect(preview.mock.calls).toEqual([[undefined]])
    expect(onResize).not.toHaveBeenCalled()
  })

  it("covers the window while it lasts, native web pages included", () => {
    const { line, container } = setup()
    const shield = () => container.querySelector("[data-covers-web-pages]")
    expect(shield()).toBeNull()
    fireEvent.pointerDown(line, at(300))
    expect(shield()).not.toBeNull()
    fireEvent.pointerUp(line, at(300, { buttons: 0 }))
    expect(shield()).toBeNull()
  })

  it("resets on a double click", () => {
    const { line, onReset } = setup()
    fireEvent.doubleClick(line)
    expect(onReset).toHaveBeenCalledOnce()
  })
})

describe("a divider with the keyboard", () => {
  it("moves with the arrows, and to its limits with Home and End", () => {
    const { line, onResize } = setup()
    for (const press of [
      { key: "ArrowRight" },
      { key: "ArrowLeft", shiftKey: true },
      { key: "Home" },
      { key: "End" },
    ]) {
      fireEvent.keyDown(line, press)
    }
    expect(onResize.mock.calls).toEqual([[316], [236], [180], [400]])
  })

  it("leaves other keys and shortcuts to the app", () => {
    const { line, onResize } = setup()
    // fireEvent is false when the divider took the key for itself.
    expect(fireEvent.keyDown(line, { key: "ArrowUp" })).toBe(true)
    expect(fireEvent.keyDown(line, { key: "Tab" })).toBe(true)
    expect(fireEvent.keyDown(line, { key: "ArrowRight", ctrlKey: true })).toBe(
      true,
    )
    expect(onResize).not.toHaveBeenCalled()
  })
})
