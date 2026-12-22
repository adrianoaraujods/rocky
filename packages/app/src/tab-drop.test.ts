import { describe, expect, it } from "vitest"

import {
  initialLayout,
  layout,
  layoutPanels,
  type LayoutAction,
  type LayoutState,
  type SidebarEdge,
} from "./layout.ts"
import {
  type DropGeometry,
  type DropRegion,
  type DropResult,
  resolveDrop,
  type StripGeometry,
} from "./tab-drop.ts"
import { TOOLS } from "./test-tools.ts"
import { type WindowFrame, windowRects } from "./tiling.ts"

const DESKTOP: WindowFrame = {
  window: { x: 0, y: 0, width: 1280, height: 720 },
  body: { x: 0, y: 49, width: 1280, height: 671 },
  mainInsets: { top: 0, bottom: 0 },
  narrow: false,
}

const PHONE: WindowFrame = {
  window: { x: 0, y: 0, width: 500, height: 800 },
  body: { x: 0, y: 49, width: 500, height: 751 },
  mainInsets: { top: 0, bottom: 0 },
  narrow: true,
}

/** Strips as the app draws them: 29px bars, or 128px columns at the sides. */
function geometryOf(state: LayoutState, frame: WindowFrame): DropGeometry {
  const { panels } = windowRects(state, frame)
  const sides = new Map(
    (["left", "right"] as const).flatMap((edge) =>
      (state.sidebars[edge]?.panels ?? []).map(({ id }) => [id, edge] as const),
    ),
  )
  const strips = layoutPanels(state).flatMap((panel): StripGeometry[] => {
    const rect = panels.get(panel.id)
    if (!rect) return []
    const edge = sides.get(panel.id)
    const bar = edge
      ? {
          ...rect,
          x: edge === "right" ? rect.x + rect.width - 128 : rect.x,
          width: 128,
        }
      : { ...rect, height: 29 }
    return [
      {
        panelId: panel.id,
        rect: bar,
        view: bar,
        vertical: edge !== undefined,
        tabs: panel.tabs.map((tab, i) => ({
          id: tab.id,
          rect: edge
            ? { x: bar.x, y: bar.y + i * 28, width: 128, height: 28 }
            : { x: bar.x + i * 100, y: bar.y, width: 100, height: 29 },
        })),
      },
    ]
  })
  return { ...frame, strips }
}

function drop(
  state: LayoutState,
  tabId: string,
  x: number,
  y: number,
  previous?: DropRegion,
  frame: WindowFrame = DESKTOP,
): DropResult {
  return resolveDrop({
    point: { x, y },
    geometry: geometryOf(state, frame),
    state,
    tabId,
    tools: TOOLS,
    previous,
  })
}

function after(state: LayoutState, ...actions: LayoutAction[]): LayoutState {
  return actions.reduce(layout, state)
}

function open(...names: string[]): LayoutAction[] {
  return names.map((name) => ({
    type: "openNote",
    note: { path: `${name}.typ`, name, text: "" },
  }))
}

const SPLIT: LayoutAction = { type: "splitPanel" }

/** A and B in the left main panel (409–844), C in the right one (844–1280). */
function twoPanels(): LayoutState {
  return after(initialLayout(TOOLS), ...open("A", "B"), SPLIT, ...open("C"))
}

/** One main panel (409–1280) holding only A. */
function onePanel(): LayoutState {
  return after(initialLayout(TOOLS), ...open("A"))
}

/** Where the dragged tab's panel is once the resolved action has run. */
function landed(state: LayoutState, result: DropResult) {
  const next = layout(state, result.target!.action)
  return windowRects(next, {
    ...DESKTOP,
    drawer: result.target!.drawer,
  }).panels.get(next.focusedPanelId)
}

describe("dropping in a tab strip", () => {
  it("inserts before the first tab whose middle the pointer has not passed", () => {
    const state = twoPanels()
    const first = drop(state, "C.typ", 440, 60)
    expect(first.target?.action).toMatchObject({ type: "moveTab", toIndex: 0 })
    expect(first.target?.label).toBe("Move here")
    expect(first.target?.line).toMatchObject({ x: 409, width: 3, height: 29 })

    const second = drop(state, "C.typ", 480, 60)
    expect(second.target?.action).toMatchObject({ toIndex: 1 })
    expect(second.target?.line?.x).toBe(507.5)

    // The empty space after the tabs is the end of the strip.
    const end = drop(state, "C.typ", 800, 60)
    expect(end.target?.action).toMatchObject({ toIndex: 2 })
    expect(end.target?.line?.x).toBe(607.5)
  })

  it("inserts between the stacked tabs of a side sidebar", () => {
    const result = drop(twoPanels(), "C.typ", 60, 49 + 28 + 20)
    expect(result.region).toMatchObject({ kind: "strip", index: 2 })
    expect(result.target?.line).toMatchObject({ x: 0, width: 128, height: 3 })
    expect(result.target?.line?.y).toBe(49 + 56 - 1.5)
  })

  it("has no target where the tab already is", () => {
    const state = twoPanels()
    expect(drop(state, "A.typ", 420, 60).target).toBeUndefined()
    expect(drop(state, "A.typ", 480, 60).target).toBeUndefined()
    expect(drop(state, "A.typ", 600, 60).target).toBeDefined()
  })

  it("does not flicker around a tab's middle", () => {
    const state = twoPanels()
    const before = drop(state, "C.typ", 458, 60)
    expect(before.region).toMatchObject({ index: 0 })
    expect(drop(state, "C.typ", 460, 60, before.region).region).toEqual(
      before.region,
    )
    const past = drop(state, "C.typ", 464, 60, before.region)
    expect(past.region).toMatchObject({ index: 1 })
    expect(drop(state, "C.typ", 457, 60, past.region).region).toEqual(
      past.region,
    )
  })
})

describe("dropping on a panel", () => {
  it.each([
    ["left", 860, 400, "Split left"],
    ["right", 1240, 400, "Split right"],
    ["top", 1060, 90, "Split up"],
    ["bottom", 1060, 690, "Split down"],
  ] as const)("splits it on its %s side", (side, x, y, label) => {
    const state = twoPanels()
    const result = drop(state, "B.typ", x, y)
    expect(result.region).toMatchObject({ kind: "side", side })
    expect(result.target?.label).toBe(label)
    const { preview } = result.target!
    expect(preview).toEqual(landed(state, result))
    expect(preview.width).toBe(
      side === "top" || side === "bottom" ? 435.5 : 217.75,
    )
    expect(preview.height).toBe(
      side === "top" || side === "bottom" ? 335.5 : 671,
    )
    // The panel it splits is shown taking the other half.
    expect(result.target?.others).toHaveLength(1)
  })

  it("joins it at its centre, showing the whole panel", () => {
    const state = twoPanels()
    const result = drop(state, "B.typ", 1062, 400)
    expect(result.region?.kind).toBe("centre")
    expect(result.target?.label).toBe("Move here")
    expect(result.target?.preview).toEqual({
      x: 844.5,
      y: 49,
      width: 435.5,
      height: 671,
    })
  })

  it("shows the true place when the tab's old panel goes away", () => {
    // C is alone: moving it left of the other panel swaps the two.
    const state = twoPanels()
    const result = drop(state, "C.typ", 440, 400)
    expect(result.target?.label).toBe("Split left")
    expect(result.target?.preview).toEqual({
      x: 409,
      y: 49,
      width: 435.5,
      height: 671,
    })
    expect(result.target?.others).toEqual([
      { x: 844.5, y: 49, width: 435.5, height: 671 },
    ])
  })

  it("has no target for its own panel's centre", () => {
    expect(drop(twoPanels(), "A.typ", 620, 400).target).toBeUndefined()
  })

  it("has no target for splitting a one-tab panel onto itself", () => {
    const state = onePanel()
    for (const [x, y] of [
      [440, 400],
      [1200, 400],
      [840, 100],
      [840, 690],
    ]) {
      expect(drop(state, "A.typ", x, y)).not.toHaveProperty("target")
    }
  })

  it("has no target beside the panel the tab is already beside", () => {
    const state = after(initialLayout(TOOLS), ...open("A"), SPLIT, ...open("C"))
    expect(drop(state, "C.typ", 800, 400)).toEqual({
      region: expect.objectContaining({ kind: "side", side: "right" }),
    })
  })

  it("does not flicker between a side and the centre, nor between sides", () => {
    // The right panel's left side is 30% of its width deep: up to 975.15.
    const state = twoPanels()
    const side = drop(state, "B.typ", 972, 400)
    expect(side.region).toMatchObject({ kind: "side", side: "left" })
    expect(drop(state, "B.typ", 977, 400, side.region).region).toEqual(
      side.region,
    )
    const centre = drop(state, "B.typ", 980, 400, side.region)
    expect(centre.region?.kind).toBe("centre")
    expect(drop(state, "B.typ", 973, 400, centre.region).region).toEqual(
      centre.region,
    )
    expect(drop(state, "B.typ", 968, 400, centre.region).region?.kind).toBe(
      "side",
    )
  })

  it("does not flicker between two panels", () => {
    const state = twoPanels()
    const right = drop(state, "tool:search", 846, 400)
    const held = drop(state, "tool:search", 842, 400, right.region)
    expect(held.region).toEqual(right.region)
    expect(
      drop(state, "tool:search", 838, 400, right.region).region,
    ).not.toEqual(right.region)
  })

  it("joins instead of splitting at the panel cap", () => {
    const state = after(
      initialLayout(TOOLS),
      ...open("A", "B"),
      SPLIT,
      ...open("C"),
      SPLIT,
      ...open("D"),
      SPLIT,
      ...open("E"),
    )
    const target = windowRects(state, DESKTOP).panels.get(
      state.main.panels[1].id,
    )!
    const result = drop(state, "A.typ", target.x + 4, 400)
    expect(result.region?.kind).toBe("centre")
    expect(result.target?.label).toBe("Move here")
  })

  it("keeps a tiny panel usable: no split it has no room for, always a centre", () => {
    const small: WindowFrame = {
      ...DESKTOP,
      window: { x: 0, y: 0, width: 660, height: 240 },
      body: { x: 0, y: 49, width: 660, height: 191 },
    }
    const state = twoPanels()
    const { panels } = windowRects(state, small)
    const right = panels.get(state.main.panels[1].id)!
    for (const [x, y] of [
      [right.x + 30, right.y + 100],
      [right.x + right.width / 2, right.y + 40],
      [right.x + right.width / 2, right.y + 160],
    ]) {
      const result = drop(state, "A.typ", x, y, undefined, small)
      expect(result.region?.kind).toBe("centre")
      expect(result.target?.label).toBe("Move here")
    }
  })

  it("has no target outside the window", () => {
    expect(drop(twoPanels(), "A.typ", -5, 300)).toEqual({})
    expect(drop(twoPanels(), "A.typ", 600, 721)).toEqual({})
  })
})

describe("dropping on the window's edge", () => {
  it.each([
    ["right", 1275, 400, { x: 872, y: 49, width: 384, height: 671 }],
    ["bottom", 840, 715, { x: 0, y: 465, width: 1280, height: 231 }],
    ["top", 840, 20, { x: 0, y: 49, width: 1280, height: 231 }],
  ] as const)(
    "creates the %s sidebar, shown at the size it gets",
    (edge, x, y, place) => {
      const state = twoPanels()
      const result = drop(state, "A.typ", x, y)
      expect(result.region).toEqual({ kind: "edge", edge })
      expect(result.target?.label).toBe(`New ${edge} sidebar`)
      expect(result.target?.preview).toEqual(place)
      expect(result.target?.preview).toEqual(landed(state, result))
    },
  )

  it("tells the window's edge from the panel's just inside it", () => {
    const state = twoPanels()
    expect(drop(state, "A.typ", 1262, 400).region?.kind).toBe("edge")
    expect(drop(state, "A.typ", 1255, 400).target?.label).toBe("Split right")
  })

  it("does not flicker at the band's inner boundary", () => {
    const state = twoPanels()
    const edge = drop(state, "A.typ", 1262, 400)
    expect(drop(state, "A.typ", 1257, 400, edge.region).region).toEqual(
      edge.region,
    )
    expect(drop(state, "A.typ", 1250, 400, edge.region).region?.kind).toBe(
      "side",
    )
    expect(drop(state, "A.typ", 1257, 400).region?.kind).toBe("side")
  })

  it("leaves the whole tab strip below the app's header to insertions", () => {
    expect(drop(twoPanels(), "C.typ", 500, 54).region?.kind).toBe("strip")
  })

  it("joins the sidebar an edge already has, expanding a collapsed one", () => {
    const state = after(twoPanels(), {
      type: "setSidebarCollapsed",
      collapsed: true,
    })
    const result = drop(state, "A.typ", 22, 400)
    expect(result.target?.label).toBe("Move to left sidebar")
    expect(result.target?.preview).toEqual({
      x: 0,
      y: 49,
      width: 384,
      height: 671,
    })
  })

  it("has no target for the only tab of the sidebar already there", () => {
    const state = layout(onePanel(), {
      type: "moveTabToEdge",
      tabId: "A.typ",
      edge: "bottom",
    })
    expect(drop(state, "A.typ", 640, 715).target).toBeUndefined()
  })
})

describe("dragging a tool's permanent instance", () => {
  it("opens another one in the main zone, and says so", () => {
    const state = twoPanels()
    expect(drop(state, "tool:search", 1062, 400).target?.label).toBe(
      "Open another Search here",
    )
    expect(drop(state, "tool:search", 1000, 60).target?.label).toBe(
      "Open another Search here",
    )
    const split = drop(state, "tool:search", 1062, 690)
    expect(split.target?.label).toBe("Open another Search below")
    expect(split.target?.preview).toEqual(landed(state, split))
  })

  it("is refused in the main zone when the tool has no extra instances", () => {
    const state = twoPanels()
    for (const [x, y] of [
      [1062, 400],
      [1062, 690],
      [1000, 60],
    ]) {
      const result = drop(state, "tool:backlinks", x, y)
      expect(result.target).toBeUndefined()
      expect(result.refused).toBe("Backlinks stays in a sidebar")
    }
  })

  it("moves between sidebars", () => {
    const result = drop(twoPanels(), "tool:backlinks", 1275, 400)
    expect(result.target?.label).toBe("New right sidebar")
    expect(result.refused).toBeUndefined()
  })

  it("stacks panels in a side sidebar, which is too narrow to halve", () => {
    const state = twoPanels()
    expect(drop(state, "tool:search", 250, 690).target?.label).toBe(
      "Split down",
    )
    expect(drop(state, "tool:search", 370, 380).target).toBeUndefined()
  })
})

const phone = (
  state: LayoutState,
  tabId: string,
  x: number,
  y: number,
  drawer?: SidebarEdge,
) => drop(state, tabId, x, y, undefined, { ...PHONE, drawer })

describe("on a phone", () => {
  it("shows an edge drop as the drawer it opens", () => {
    const result = phone(onePanel(), "A.typ", 495, 400)
    expect(result.target?.label).toBe("New right sidebar")
    expect(result.target?.drawer).toBe("right")
    expect(result.target?.preview).toEqual({
      x: 51,
      y: 0,
      width: 449,
      height: 800,
    })
  })

  it("does not split the main zone, which shows one panel at a time", () => {
    const state = twoPanels()
    const result = phone(state, "tool:search", 60, 400)
    expect(result.region?.kind).toBe("centre")
  })

  it("reaches the main zone beside an open drawer", () => {
    const state = onePanel()
    expect(phone(state, "tool:search", 470, 400, "left").target?.label).toBe(
      "Open another Search here",
    )
    expect(phone(state, "tool:search", 300, 780, "left").target?.label).toBe(
      "Split down",
    )
  })
})
