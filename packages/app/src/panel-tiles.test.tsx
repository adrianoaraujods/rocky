import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Panel } from "./layout.ts"
import { PanelTiles, type PanelTilesProps } from "./panel-tiles.tsx"

const originalRect = HTMLElement.prototype.getBoundingClientRect

afterEach(() => {
  cleanup()
  HTMLElement.prototype.getBoundingClientRect = originalRect
})

function weight(tile: Element): number {
  return Number(
    (tile as HTMLElement).style.getPropertyValue("--panel-weight") || 0,
  )
}

/** Gives each tile a width by its weight in a zone 900 pixels wide. */
function layOut() {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const all = [...(this.parentElement?.children ?? [])]
    const sum = all.reduce((total, tile) => total + weight(tile), 0)
    return new DOMRect(0, 0, sum ? (900 * weight(this)) / sum : 0, 500)
  }
}

function setup(panels: Panel[]) {
  layOut()
  const onResize = vi.fn<PanelTilesProps["onResize"]>()
  render(
    <PanelTiles zone="main zone" panels={panels} onResize={onResize}>
      {(panel) => <p>{panel.id}</p>}
    </PanelTiles>,
  )
  return onResize
}

const panel = (id: string, size?: number): Panel => ({ id, tabs: [], size })

describe("a zone's panels", () => {
  it("have no divider alone, and one between each two", () => {
    setup([panel("a")])
    expect(screen.queryByRole("separator")).toBeNull()
    cleanup()
    setup([panel("a"), panel("b"), panel("c")])
    expect(
      screen.getAllByRole("separator").map((line) => line.ariaLabel),
    ).toEqual([
      "Resize main zone panels 1 and 2",
      "Resize main zone panels 2 and 3",
    ])
  })

  it("trade weight across the divider that moves", () => {
    const onResize = setup([panel("a"), panel("b"), panel("c")])
    const [line] = screen.getAllByRole("separator")
    expect(line.getAttribute("aria-valuenow")).toBe("300")
    fireEvent.keyDown(line, { key: "ArrowLeft", shiftKey: true })
    expect(onResize).toHaveBeenCalledWith({ a: 0.7867, b: 1.2133, c: 1 })
  })

  it("share evenly again on a double click", () => {
    const onResize = setup([panel("a", 0.5), panel("b", 1.5)])
    fireEvent.doubleClick(screen.getByRole("separator"))
    expect(onResize).toHaveBeenCalledWith({ a: undefined, b: undefined })
    cleanup()
    const three = setup([panel("a", 0.5), panel("b", 1), panel("c", 1.5)])
    fireEvent.doubleClick(screen.getAllByRole("separator")[0])
    expect(three).toHaveBeenCalledWith({ a: 0.75, b: 0.75, c: 1.5 })
  })
})
