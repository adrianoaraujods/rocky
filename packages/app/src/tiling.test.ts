import { describe, expect, it } from "vitest"

import {
  initialLayout,
  layout,
  type LayoutState,
  newPanel,
  type Zone,
} from "./layout.ts"
import { TOOLS } from "./test-tools.ts"
import {
  splitZone,
  tilePanelIds,
  tileRects,
  type WindowFrame,
  windowRects,
  zoneTiling,
} from "./tiling.ts"

const AREA = { x: 0, y: 0, width: 800, height: 600 }

function zone(...ids: string[]): Zone {
  return { panels: ids.map((id) => ({ id, tabs: [] })) }
}

function rects(of: Zone, key: "main" | "left" | "bottom" = "main") {
  return Object.fromEntries(tileRects(zoneTiling(of, key), AREA))
}

const panel = (id: string) => ({ ...newPanel(), id })

describe("tiling a zone", () => {
  it("lines panels up left to right, and stacks them in a side sidebar", () => {
    expect(rects(zone("a", "b"))).toEqual({
      a: { x: 0, y: 0, width: 400, height: 600 },
      b: { x: 400, y: 0, width: 400, height: 600 },
    })
    expect(rects(zone("a", "b"), "left")).toEqual({
      a: { x: 0, y: 0, width: 800, height: 300 },
      b: { x: 0, y: 300, width: 800, height: 300 },
    })
    expect(rects(zone("a", "b"), "bottom").b.x).toBe(400)
  })

  it.each([
    ["left", { x: 400, y: 0, width: 200, height: 600 }],
    ["right", { x: 600, y: 0, width: 200, height: 600 }],
    ["top", { x: 400, y: 0, width: 400, height: 300 }],
    ["bottom", { x: 400, y: 300, width: 400, height: 300 }],
  ] as const)("a %s split takes half of its target only", (side, place) => {
    const next = splitZone(zone("a", "b"), "main", "b", panel("c"), side)
    expect(rects(next).c).toEqual(place)
    expect(rects(next).a).toEqual({ x: 0, y: 0, width: 400, height: 600 })
  })

  it("keeps panels in reading order", () => {
    const next = splitZone(zone("a", "b"), "main", "b", panel("c"), "top")
    expect(next.panels.map(({ id }) => id)).toEqual(["a", "c", "b"])
    expect(tilePanelIds(zoneTiling(next, "main"))).toEqual(["a", "c", "b"])
  })

  it("gives a panel's place to its neighbours when it goes away", () => {
    const next = splitZone(zone("a", "b"), "main", "b", panel("c"), "bottom")
    const without = {
      ...next,
      panels: next.panels.filter(({ id }) => id !== "b"),
    }
    expect(rects(without)).toEqual({
      a: { x: 0, y: 0, width: 400, height: 600 },
      c: { x: 400, y: 0, width: 400, height: 600 },
    })
  })

  it("still places a panel its tiling does not know", () => {
    const split = splitZone(zone("a"), "main", "a", panel("b"), "bottom")
    const more = { ...split, panels: [...split.panels, panel("c")] }
    expect(rects(more).c).toEqual({ x: 400, y: 0, width: 400, height: 600 })
  })
})

const FRAME: WindowFrame = {
  window: { x: 0, y: 0, width: 1280, height: 720 },
  body: { x: 0, y: 49, width: 1280, height: 671 },
  mainInsets: { top: 0, bottom: 0 },
  narrow: false,
}

function withEdges(...edges: ("right" | "top" | "bottom")[]): LayoutState {
  const tools = ["search", "backlinks", "toc"]
  return edges.reduce(
    (state, edge, i) =>
      layout(state, {
        type: "moveTabToEdge",
        tabId: `tool:${tools[i]}`,
        edge,
      }),
    initialLayout(TOOLS),
  )
}

describe("the window's zones", () => {
  it("gives sidebars their size and the main zone the rest", () => {
    const { zones } = windowRects(withEdges("right", "top", "bottom"), FRAME)
    expect(zones.top).toEqual({ x: 0, y: 49, width: 1280, height: 231 })
    expect(zones.left).toEqual({ x: 0, y: 305, width: 384, height: 159 })
    expect(zones.main).toEqual({ x: 409, y: 305, width: 462, height: 159 })
    expect(zones.right).toEqual({ x: 872, y: 305, width: 384, height: 159 })
    expect(zones.bottom).toEqual({ x: 0, y: 465, width: 1280, height: 231 })
  })

  it("leaves a collapsed sidebar its handle and hides its panels", () => {
    const state = layout(initialLayout(TOOLS), {
      type: "setSidebarCollapsed",
      collapsed: true,
    })
    const { zones, panels } = windowRects(state, FRAME)
    expect(zones.left).toBeUndefined()
    expect(zones.main?.x).toBe(25)
    expect(panels.size).toBe(1)
  })

  it("caps sidebars in a small window", () => {
    const { zones } = windowRects(initialLayout(TOOLS), {
      ...FRAME,
      body: { ...FRAME.body, width: 700 },
    })
    expect(zones.left?.width).toBe(255)
  })

  it("shows one main panel and the open drawer on a phone", () => {
    const state = layout(initialLayout(TOOLS), { type: "splitPanel" })
    const phone: WindowFrame = {
      ...FRAME,
      window: { x: 0, y: 0, width: 500, height: 800 },
      body: { x: 0, y: 49, width: 500, height: 751 },
      narrow: true,
    }
    expect([...windowRects(state, phone).panels.keys()]).toEqual([
      state.focusedPanelId,
    ])
    const open = windowRects(state, { ...phone, drawer: "left" })
    expect(open.zones.left).toEqual({ x: 0, y: 0, width: 449, height: 800 })
  })
})
