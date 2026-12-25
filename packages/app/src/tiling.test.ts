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
  cornerPanel,
  topPanels,
  resizeZone,
  splitZone,
  tilesAcross,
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
  return Object.fromEntries(tileRects(zoneTiling(of, key), AREA).panels)
}

const panel = (id: string) => ({ ...newPanel(), id })

describe("tiling a zone", () => {
  it("lines panels up left to right, and stacks them in a side sidebar", () => {
    expect(rects(zone("a", "b"))).toEqual({
      a: { x: 0, y: 0, width: 399.5, height: 600 },
      b: { x: 400.5, y: 0, width: 399.5, height: 600 },
    })
    expect(rects(zone("a", "b"), "left")).toEqual({
      a: { x: 0, y: 0, width: 800, height: 299.5 },
      b: { x: 0, y: 300.5, width: 800, height: 299.5 },
    })
    expect(rects(zone("a", "b"), "bottom").b.x).toBe(400.5)
  })

  it.each([
    ["left", { x: 400.5, y: 0, width: 199.25, height: 600 }],
    ["right", { x: 600.75, y: 0, width: 199.25, height: 600 }],
    ["top", { x: 400.5, y: 0, width: 399.5, height: 299.5 }],
    ["bottom", { x: 400.5, y: 300.5, width: 399.5, height: 299.5 }],
  ] as const)("a %s split takes half of its target only", (side, place) => {
    const next = splitZone(zone("a", "b"), "main", "b", panel("c"), side)
    expect(rects(next).c).toEqual(place)
    expect(rects(next).a).toEqual({ x: 0, y: 0, width: 399.5, height: 600 })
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
      a: { x: 0, y: 0, width: 399.5, height: 600 },
      c: { x: 400.5, y: 0, width: 399.5, height: 600 },
    })
  })

  it("still places a panel its tiling does not know", () => {
    const split = splitZone(zone("a"), "main", "a", panel("b"), "bottom")
    const more = { ...split, panels: [...split.panels, panel("c")] }
    expect(rects(more).c).toEqual({ x: 400.5, y: 0, width: 399.5, height: 600 })
  })

  it("puts a line between each two tiles and names the group it resizes", () => {
    const next = splitZone(zone("a", "b"), "main", "b", panel("c"), "bottom")
    const { dividers } = tileRects(zoneTiling(next, "main"), AREA)
    expect(dividers).toMatchObject([
      {
        axis: "x",
        path: [],
        before: 0,
        between: ["a", "b"],
        rect: { x: 399.5, y: 0, width: 1, height: 600 },
      },
      {
        axis: "y",
        path: [1],
        before: 0,
        between: ["b", "c"],
        rect: { x: 400.5, y: 299.5, width: 399.5, height: 1 },
      },
    ])
    expect(tilesAcross(zoneTiling(next, "main"), "row")).toBe(2)
    expect(tilesAcross(zoneTiling(next, "main"), "column")).toBe(2)
  })
})

describe("resized tiles", () => {
  const sized = resizeZone(zone("a", "b"), {
    zone: "main",
    path: [],
    sizes: [0.5, 1.5],
  })

  it("share the zone by weight, never under the minimum", () => {
    expect(rects(sized).a.width).toBe(199.75)
    const least = resizeZone(sized, {
      zone: "main",
      path: [],
      sizes: [0.01, 1.99],
    })
    expect(rects(least).a.width).toBe(160)
    expect(rects(least).b.width).toBe(639)
  })

  it("give a split exactly half of the target, and its place when it goes", () => {
    const wide = rects(sized).b
    const next = splitZone(sized, "main", "b", panel("c"), "right")
    expect(rects(next).a).toEqual(rects(sized).a)
    expect(rects(next).b.width).toBe((wide.width - 1) / 2)
    expect(rects(next).c.width).toBe((wide.width - 1) / 2)
    const without = {
      ...next,
      panels: next.panels.filter(({ id }) => id !== "b"),
    }
    expect(rects(without).c).toEqual(wide)
  })

  it("fill the zone once those with most of the weight are gone", () => {
    const left = { ...sized, panels: sized.panels.slice(0, 1) }
    expect(rects(left).a).toEqual(AREA)
  })

  it("resize inside a nested group only", () => {
    const nested = splitZone(sized, "main", "b", panel("c"), "bottom")
    const next = resizeZone(nested, {
      zone: "main",
      path: [1],
      sizes: [1.5, 0.5],
    })
    expect(rects(next).a).toEqual(rects(nested).a)
    expect(rects(next).b.height).toBe(599 * 0.75)
  })
})

const FRAME: WindowFrame = {
  window: { x: 0, y: 0, width: 1280, height: 720 },
  body: { x: 44, y: 0, width: 1236, height: 720 },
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

const cornerOf = (area: Zone) => cornerPanel(zoneTiling(area, "main"))

describe("the panel in the top right corner", () => {
  it("is the last one across and the first one down", () => {
    const one: Zone = { panels: [panel("a")] }
    expect(cornerOf(one)).toBe("a")
    const beside = splitZone(one, "main", "a", panel("b"), "right")
    expect(cornerOf(beside)).toBe("b")
    expect(cornerOf(splitZone(beside, "main", "b", panel("c"), "bottom"))).toBe(
      "b",
    )
    expect(cornerOf(splitZone(beside, "main", "b", panel("c"), "top"))).toBe(
      "c",
    )
  })
})

const topOf = (area: Zone) => topPanels(zoneTiling(area, "main"))

describe("the panels along the top", () => {
  it("are those with nothing above them", () => {
    const one: Zone = { panels: [panel("a")] }
    const beside = splitZone(one, "main", "a", panel("b"), "right")
    expect(topOf(beside)).toEqual(["a", "b"])
    expect(topOf(splitZone(beside, "main", "b", panel("c"), "bottom"))).toEqual(
      ["a", "b"],
    )
    expect(topOf(splitZone(beside, "main", "a", panel("c"), "top"))).toEqual([
      "c",
      "b",
    ])
  })
})

describe("the window's zones", () => {
  it("gives sidebars their size and the main zone the rest", () => {
    const { zones } = windowRects(withEdges("right", "bottom"), FRAME)
    expect(zones.left).toEqual({ x: 44, y: 0, width: 300, height: 463 })
    expect(zones.main).toEqual({ x: 345, y: 0, width: 634, height: 463 })
    expect(zones.right).toEqual({ x: 980, y: 0, width: 300, height: 463 })
    expect(zones.bottom).toEqual({ x: 44, y: 464, width: 1236, height: 256 })
  })

  it("uses the sizes sidebars were given", () => {
    const state = layout(withEdges("right", "top"), {
      type: "resizeSidebars",
      sizes: { left: 200, right: 260, top: 120 },
    })
    const { zones } = windowRects(state, FRAME)
    expect(zones.top).toEqual({ x: 44, y: 0, width: 1236, height: 120 })
    expect(zones.left).toEqual({ x: 44, y: 121, width: 200, height: 599 })
    expect(zones.main).toEqual({ x: 245, y: 121, width: 774, height: 599 })
    expect(zones.right).toEqual({ x: 1020, y: 121, width: 260, height: 599 })
  })

  it("gives a collapsed sidebar's room to the main zone", () => {
    const state = layout(initialLayout(TOOLS), {
      type: "setSidebarCollapsed",
      collapsed: true,
    })
    const { zones, panels } = windowRects(state, FRAME)
    expect(zones.left).toBeUndefined()
    expect(zones.main).toEqual(FRAME.body)
    expect(panels.size).toBe(1)
  })

  it("takes from the sidebars first in a small window", () => {
    const { zones } = windowRects(withEdges("right"), {
      ...FRAME,
      body: { ...FRAME.body, width: 700 },
    })
    expect(zones.left?.width).toBeCloseTo(229, 0)
    expect(zones.right?.width).toBe(zones.left?.width)
    expect(zones.main?.width).toBeCloseTo(240, 0)
  })

  it("shows one main panel and the open drawer on a phone", () => {
    const state = layout(initialLayout(TOOLS), { type: "splitPanel" })
    const phone: WindowFrame = {
      ...FRAME,
      window: { x: 0, y: 0, width: 500, height: 800 },
      body: { x: 0, y: 48, width: 500, height: 752 },
      narrow: true,
    }
    expect([...windowRects(state, phone).panels.keys()]).toEqual([
      state.focusedPanelId,
    ])
    // A phone has buttons for its drawers, not a ribbon beside the panel.
    expect(windowRects(state, phone).zones.main).toEqual(phone.body)
    const open = windowRects(state, { ...phone, drawer: "left" })
    expect(open.zones.left).toEqual({ x: 44, y: 0, width: 405, height: 800 })
  })
})
