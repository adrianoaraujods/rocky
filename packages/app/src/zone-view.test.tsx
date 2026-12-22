import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { type ComponentProps, useEffect } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { Zone } from "./layout.ts"
import { resizeZone, splitZone, type TileSizes } from "./tiling.ts"
import { ZoneView } from "./zone-view.tsx"

const originalRect = HTMLElement.prototype.getBoundingClientRect

// A zone 902 pixels wide: 300 for each of three panels and two lines.
beforeEach(() => {
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 902, 500)
})
afterEach(() => {
  cleanup()
  HTMLElement.prototype.getBoundingClientRect = originalRect
})

const zoneOf = (...ids: string[]): Zone => ({
  panels: ids.map((id) => ({ id, tabs: [] })),
})
const weighted = (zone: Zone, ...sizes: number[]) =>
  resizeZone(zone, { zone: "main", path: [], sizes })

function setup(
  zone: Zone,
  content: ComponentProps<typeof ZoneView>["children"] = (panel) => (
    <p>{panel.id}</p>
  ),
) {
  const onResize = vi.fn<(sizes: TileSizes) => void>()
  const view = (next: Zone) => (
    <ZoneView zone={next} zoneKey="main" name="main zone" onResize={onResize}>
      {content}
    </ZoneView>
  )
  const { rerender } = render(view(zone))
  return { onResize, show: (next: Zone) => rerender(view(next)) }
}

function widthOf(id: string) {
  const tile = screen.getByText(id).closest<HTMLElement>("[data-panel-tile]")!
  return parseFloat(tile.style.getPropertyValue("--w"))
}

describe("a zone's panels", () => {
  it("have no divider alone, and one between each two", () => {
    setup(zoneOf("a"))
    expect(screen.queryByRole("separator")).toBeNull()
    cleanup()
    setup(zoneOf("a", "b", "c"))
    expect(
      screen.getAllByRole("separator").map((line) => line.ariaLabel),
    ).toEqual([
      "Resize main zone panels 1 and 2",
      "Resize main zone panels 2 and 3",
    ])
  })

  it("trade weight across the divider that moves", () => {
    const { onResize } = setup(zoneOf("a", "b", "c"))
    const [line] = screen.getAllByRole("separator")
    expect(line.getAttribute("aria-valuenow")).toBe("300")
    fireEvent.keyDown(line, { key: "ArrowLeft", shiftKey: true })
    expect(onResize).toHaveBeenCalledWith({
      zone: "main",
      path: [],
      sizes: [0.7867, 1.2133, 1],
    })
  })

  it("share evenly again on a double click", () => {
    const { onResize } = setup(weighted(zoneOf("a", "b"), 0.5, 1.5))
    fireEvent.doubleClick(screen.getByRole("separator"))
    expect(onResize).toHaveBeenCalledWith({
      zone: "main",
      path: [],
      sizes: [undefined, undefined],
    })
    cleanup()
    const three = setup(weighted(zoneOf("a", "b", "c"), 0.5, 1, 1.5))
    fireEvent.doubleClick(screen.getAllByRole("separator")[0])
    expect(three.onResize).toHaveBeenCalledWith({
      zone: "main",
      path: [],
      sizes: [0.75, 0.75, 1.5],
    })
  })

  it("follow a dragged divider, and go back when it is given up", () => {
    const { onResize } = setup(zoneOf("a", "b", "c"))
    const [line] = screen.getAllByRole("separator")
    const at = { pointerId: 1, isPrimary: true, button: 0, buttons: 1 }
    fireEvent.pointerDown(line, { ...at, clientX: 300 })
    fireEvent.pointerMove(line, { ...at, clientX: 350 })
    expect(widthOf("a")).toBeCloseTo(350, 0)
    expect(widthOf("b")).toBeCloseTo(250, 0)
    expect(widthOf("c")).toBeCloseTo(300, 0)
    fireEvent.keyDown(window, { key: "Escape" })
    expect(widthOf("a")).toBe(300)
    expect(onResize).not.toHaveBeenCalled()
  })

  it("resize up and down inside a split", () => {
    const { onResize } = setup(
      splitZone(zoneOf("a", "b"), "main", "b", { id: "c", tabs: [] }, "bottom"),
    )
    const line = screen.getByRole("separator", {
      name: "Resize main zone panels 2 and 3",
    })
    expect(line.getAttribute("aria-orientation")).toBe("horizontal")
    fireEvent.keyDown(line, { key: "ArrowDown" })
    expect(onResize.mock.lastCall?.[0]).toMatchObject({ path: [1] })
  })

  it("have their new places before other listeners hear the window resize", () => {
    let seen = 0
    function Content({ id }: { id: string }) {
      useEffect(() => {
        const listen = () => {
          seen = widthOf(id)
        }
        window.addEventListener("resize", listen)
        return () => window.removeEventListener("resize", listen)
      }, [id])
      return <p>{id}</p>
    }
    setup(zoneOf("a"), (panel) => <Content id={panel.id} />)
    HTMLElement.prototype.getBoundingClientRect = () =>
      new DOMRect(0, 0, 500, 300)
    fireEvent(window, new Event("resize"))
    expect(seen).toBe(500)
  })

  it("never remount because a neighbour is split off or goes away", () => {
    const mounted = vi.fn<(id: string) => void>()
    function Content({ id }: { id: string }) {
      useEffect(() => mounted(id), [id])
      return <p>{id}</p>
    }
    const zone = zoneOf("a", "b")
    const { show } = setup(zone, (panel) => <Content id={panel.id} />)
    show(splitZone(zone, "main", "a", { id: "c", tabs: [] }, "left"))
    show(zoneOf("b"))
    expect(mounted.mock.calls.flat()).toEqual(["a", "b", "c"])
  })
})
