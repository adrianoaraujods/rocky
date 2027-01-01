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
  // Below a safe area, so that the body does not start at the window's top.
  body: { x: 44, y: 49, width: 1236, height: 671 },
  mainInsets: { top: 0, bottom: 0 },
  narrow: false,
}

const PHONE: WindowFrame = {
  window: { x: 0, y: 0, width: 500, height: 800 },
  body: { x: 0, y: 49, width: 500, height: 751 },
  mainInsets: { top: 0, bottom: 0 },
  narrow: true,
}

/** Where the ribbon's strips start, under the sidebar's toggle. */
const RIBBON_TOP = 49 + 40

/** Strips as the app draws them: 29px bars, or stacked in the ribbon. */
function geometryOf(state: LayoutState, frame: WindowFrame): DropGeometry {
  const { panels } = windowRects(state, frame)
  const inRibbon = new Set(state.sidebars.left?.panels.map(({ id }) => id))
  let down = RIBBON_TOP
  const strips = layoutPanels(state).flatMap((panel): StripGeometry[] => {
    const rect = panels.get(panel.id)
    if (!rect) return []
    const vertical = inRibbon.has(panel.id)
    const bar = vertical
      ? { x: 0, y: down, width: 44, height: panel.tabs.length * 28 }
      : { ...rect, height: 29 }
    if (vertical) down += bar.height
    return [
      {
        panelId: panel.id,
        rect: bar,
        view: bar,
        vertical,
        tabs: panel.tabs.map((tab, i) => ({
          id: tab.id,
          rect: vertical
            ? { x: bar.x, y: bar.y + i * 28, width: 44, height: 28 }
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
    keep: true,
  }))
}

const SPLIT: LayoutAction = { type: "splitPanel" }
/** The left sidebar ends at 376. */
const LEFT: LayoutAction = { type: "resizeSidebars", sizes: { left: 332 } }

/** A and B in the left main panel (377–828), C in the right one (829–1280). */
function twoPanels(): LayoutState {
  return after(
    initialLayout(TOOLS),
    LEFT,
    ...open("A", "B"),
    SPLIT,
    ...open("C"),
  )
}

/** One main panel (377–1280) holding only A. */
function onePanel(): LayoutState {
  return after(initialLayout(TOOLS), LEFT, ...open("A"))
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
    const first = drop(state, "C.typ", 400, 60)
    expect(first.target?.action).toMatchObject({ type: "moveTab", toIndex: 0 })
    expect(first.target?.label).toBe("Move here")
    expect(first.target?.line).toMatchObject({ x: 377, width: 3, height: 29 })

    const second = drop(state, "C.typ", 450, 60)
    expect(second.target?.action).toMatchObject({ toIndex: 1 })
    expect(second.target?.line?.x).toBe(475.5)

    // The empty space after the tabs is the end of the strip.
    const end = drop(state, "C.typ", 800, 60)
    expect(end.target?.action).toMatchObject({ toIndex: 2 })
    expect(end.target?.line?.x).toBe(575.5)
  })

  it("inserts between the stacked tabs of the ribbon", () => {
    const result = drop(twoPanels(), "C.typ", 20, RIBBON_TOP + 28 + 20)
    expect(result.region).toMatchObject({ kind: "strip", index: 2 })
    expect(result.target?.line).toMatchObject({ x: 0, width: 44, height: 3 })
    expect(result.target?.line?.y).toBe(RIBBON_TOP + 56 - 1.5)
  })

  it("has no target where the tab already is", () => {
    const state = twoPanels()
    expect(drop(state, "A.typ", 390, 60).target).toBeUndefined()
    expect(drop(state, "A.typ", 450, 60).target).toBeUndefined()
    expect(drop(state, "A.typ", 600, 60).target).toBeDefined()
  })

  it("does not flicker around a tab's middle", () => {
    const state = twoPanels()
    const before = drop(state, "C.typ", 426, 60)
    expect(before.region).toMatchObject({ index: 0 })
    expect(drop(state, "C.typ", 428, 60, before.region).region).toEqual(
      before.region,
    )
    const past = drop(state, "C.typ", 432, 60, before.region)
    expect(past.region).toMatchObject({ index: 1 })
    expect(drop(state, "C.typ", 425, 60, past.region).region).toEqual(
      past.region,
    )
  })
})

describe("dropping on a panel", () => {
  it.each([
    ["left", 850, 400, "Split left"],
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
    expect(preview.width).toBe(side === "top" || side === "bottom" ? 451 : 225)
    expect(preview.height).toBe(side === "top" || side === "bottom" ? 335 : 671)
    // The panel it splits is shown taking the other half.
    expect(result.target?.others).toHaveLength(1)
  })

  it("joins it at its centre, showing the whole panel", () => {
    const state = twoPanels()
    const result = drop(state, "B.typ", 1062, 400)
    expect(result.region?.kind).toBe("centre")
    expect(result.target?.label).toBe("Move here")
    expect(result.target?.preview).toEqual({
      x: 829,
      y: 49,
      width: 451,
      height: 671,
    })
  })

  it("shows the true place when the tab's old panel goes away", () => {
    // C is alone: moving it left of the other panel swaps the two.
    const state = twoPanels()
    const result = drop(state, "C.typ", 440, 400)
    expect(result.target?.label).toBe("Split left")
    expect(result.target?.preview).toEqual({
      x: 377,
      y: 49,
      width: 451,
      height: 671,
    })
    expect(result.target?.others).toEqual([
      { x: 829, y: 49, width: 451, height: 671 },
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
    const state = after(onePanel(), SPLIT, ...open("C"))
    expect(drop(state, "C.typ", 800, 400)).toEqual({
      region: expect.objectContaining({ kind: "side", side: "right" }),
    })
  })

  it("does not flicker between a side and the centre, nor between sides", () => {
    // The right panel's left side is 30% of its width deep: up to 964.3.
    const state = twoPanels()
    const side = drop(state, "B.typ", 961, 400)
    expect(side.region).toMatchObject({ kind: "side", side: "left" })
    expect(drop(state, "B.typ", 966, 400, side.region).region).toEqual(
      side.region,
    )
    const centre = drop(state, "B.typ", 970, 400, side.region)
    expect(centre.region?.kind).toBe("centre")
    expect(drop(state, "B.typ", 962, 400, centre.region).region).toEqual(
      centre.region,
    )
    expect(drop(state, "B.typ", 957, 400, centre.region).region?.kind).toBe(
      "side",
    )
  })

  it("does not flicker between two panels", () => {
    const state = twoPanels()
    const right = drop(state, "tool:search", 831, 400)
    const held = drop(state, "tool:search", 826, 400, right.region)
    expect(held.region).toEqual(right.region)
    expect(
      drop(state, "tool:search", 822, 400, right.region).region,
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
      body: { x: 44, y: 49, width: 616, height: 191 },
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
    ["right", 1275, 400, { x: 980, y: 49, width: 300, height: 671 }],
    ["bottom", 840, 715, { x: 44, y: 464, width: 1236, height: 256 }],
    ["top", 840, 20, { x: 44, y: 49, width: 1236, height: 256 }],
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

  it("leaves the tab strip under the window's top edge to insertions", () => {
    const top: WindowFrame = {
      ...DESKTOP,
      body: { x: 44, y: 0, width: 1236, height: 720 },
    }
    const at = (y: number) =>
      drop(twoPanels(), "C.typ", 500, y, undefined, top).region
    expect(at(2)).toEqual({ kind: "edge", edge: "top" })
    expect(at(6)?.kind).toBe("strip")
  })

  it("reaches the edge past the end of a strip with no place for the tab", () => {
    const state = twoPanels()
    expect(drop(state, "C.typ", 1276, 60).target?.label).toBe(
      "New right sidebar",
    )
    // Another panel's tab does have a place there.
    expect(drop(state, "A.typ", 1276, 60).region?.kind).toBe("strip")
    // A slip on a tab at the window's edge is no drop on the edge.
    const alone = layout(state, {
      type: "moveTabToEdge",
      tabId: "C.typ",
      edge: "bottom",
    })
    expect(drop(alone, "C.typ", 60, 470).target).toBeUndefined()
  })

  it("joins the sidebar an edge already has, expanding a collapsed one", () => {
    const state = after(twoPanels(), {
      type: "setSidebarCollapsed",
      collapsed: true,
    })
    const result = drop(state, "A.typ", 22, 400)
    expect(result.target?.label).toBe("Move to left sidebar")
    expect(result.target?.preview).toEqual({
      x: 44,
      y: 49,
      width: 332,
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

/** `twoPanels`, with a right sidebar and everything resized. */
function resized(): LayoutState {
  return after(
    twoPanels(),
    { type: "moveTabToEdge", tabId: "tool:backlinks", edge: "right" },
    { type: "resizeSidebars", sizes: { left: 250, right: 290 } },
    { type: "resizeTiles", zone: "main", path: [], sizes: [0.7, 1.3] },
  )
}

describe("after panels and sidebars were resized", () => {
  it.each([
    ["wide", DESKTOP],
    [
      "too tight for the sizes set",
      {
        ...DESKTOP,
        window: { x: 0, y: 0, width: 900, height: 500 },
        body: { x: 44, y: 49, width: 856, height: 451 },
      },
    ],
  ])("shows every target where it lands in a window %s", (_, frame) => {
    const state = resized()
    const { panels } = windowRects(state, frame)
    const kinds = new Set<string>()
    for (const { x, y, width, height } of panels.values()) {
      for (const [across, down] of [
        [0.5, 0.5],
        [0.04, 0.5],
        [0.96, 0.5],
        [0.5, 0.9],
      ]) {
        const at = [x + width * across, y + height * down] as const
        const result = drop(state, "B.typ", ...at, undefined, frame)
        if (!result.target || result.region?.kind === "strip") continue
        kinds.add(result.region!.kind)
        const next = layout(state, result.target.action)
        expect(result.target.preview).toEqual(
          windowRects(next, frame).panels.get(next.focusedPanelId),
        )
      }
    }
    expect(kinds).toContain("centre")
    expect(kinds).toContain("side")
  })

  it("splits off half of the panel, whatever its size", () => {
    const state = resized()
    const target = windowRects(state, DESKTOP).panels.get(
      state.main.panels[1].id,
    )!
    const result = drop(state, "B.typ", target.x + target.width / 2, 690)
    expect(result.target?.label).toBe("Split down")
    expect(result.target?.preview.width).toBe(target.width)
    expect(result.target?.preview.height).toBe((target.height - 1) / 2)
  })

  it("joins a collapsed sidebar at the size it had", () => {
    const state = layout(resized(), {
      type: "setSidebarCollapsed",
      edge: "right",
      collapsed: true,
    })
    const result = drop(state, "B.typ", 1275, 400)
    expect(result.target?.preview.width).toBe(290)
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

describe("in a window beside the main one", () => {
  it("makes no sidebar at its edges", () => {
    const state = twoPanels()
    const geometry = { ...geometryOf(state, DESKTOP), mainOnly: true }
    const at = (x: number, y: number) =>
      resolveDrop({
        point: { x, y },
        geometry,
        state,
        tabId: "A.typ",
        tools: TOOLS,
      }).target?.label
    expect(at(1278, 400)).toBe("Split right")
    expect(at(1000, 718)).toBe("Split down")
  })
})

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

const over = (
  state: LayoutState,
  x: number,
  y: number,
  {
    path = "New.typ",
    taken,
    frame = DESKTOP,
  }: { path?: string; taken?: string; frame?: WindowFrame } = {},
) =>
  resolveDrop({
    point: { x, y },
    geometry: geometryOf(state, frame),
    state,
    tools: TOOLS,
    opens: {
      action: (at) => ({
        type: "openPluginFile",
        pluginId: "code",
        documentType: "code",
        file: { path, name: path },
        keep: true,
        at,
      }),
      taken: () => taken,
    },
  })

const titles = (state: LayoutState) =>
  state.main.panels.map(({ tabs }) => tabs.map(({ id }) => id))

const opened = (state: LayoutState, result: DropResult) =>
  layout(state, result.target!.action)

describe("opening what is dragged from the file tree", () => {
  it("opens at the place in a strip", () => {
    const state = twoPanels()
    const result = over(state, 450, 60)
    expect(result.target?.label).toBe("Open here")
    expect(result.target?.line?.x).toBe(475.5)
    expect(titles(opened(state, result))).toEqual([
      ["A.typ", "New.typ", "B.typ"],
      ["C.typ"],
    ])
  })

  it.each([
    [390, 400, "Open to the left", [["New.typ"], ["A.typ"]]],
    [1270 - 30, 400, "Open to the right", [["A.typ"], ["New.typ"]]],
    [800, 100, "Open above", [["New.typ"], ["A.typ"]]],
    [800, 690, "Open below", [["A.typ"], ["New.typ"]]],
  ])("opens in a new panel at %i, %i: %s", (x, y, label, panels) => {
    const state = onePanel()
    const result = over(state, x, y)
    expect(result.target?.label).toBe(label)
    expect(titles(opened(state, result))).toEqual(panels)
    expect(result.target?.preview).toEqual(landed(state, result))
  })

  it("opens in the middle, unless what is there takes it", () => {
    const state = onePanel()
    const opens = over(state, 800, 400)
    expect(opens.target?.label).toBe("Open here")
    expect(titles(opened(state, opens))).toEqual([["A.typ", "New.typ"]])

    const taken = over(state, 800, 400, { taken: "Insert link" })
    expect(taken.target).toBeUndefined()
    expect(taken.content?.label).toBe("Insert link")
  })

  it("leaves more of the middle to what takes it", () => {
    const state = onePanel()
    expect(over(state, 800, 180).target?.label).toBe("Open above")
    const taken = { taken: "Insert link" }
    expect(over(state, 800, 180, taken).content).toBeDefined()
    expect(over(state, 800, 100, taken).target?.label).toBe("Open above")
  })

  it("opens as a tab near an edge when there is no room for a panel", () => {
    const state = after(
      initialLayout(TOOLS),
      LEFT,
      ...open("A"),
      SPLIT,
      SPLIT,
      SPLIT,
    )
    expect(state.main.panels).toHaveLength(4)
    const [first] = windowRects(state, DESKTOP).panels.values()
    const result = over(state, first.x + 5, first.y + first.height / 2, {
      taken: "Insert link",
    })
    expect(result.target?.label).toBe("Open here")
    expect(titles(opened(state, result))[0]).toEqual(["A.typ", "New.typ"])
  })

  it("opens in a sidebar at the window's edge", () => {
    const state = onePanel()
    const result = over(state, 1278, 400)
    expect(result.target?.label).toBe("Open in a new right sidebar")
    const next = opened(state, result)
    expect(next.sidebars.right?.panels[0].tabs[0].id).toBe("New.typ")
    expect(over(next, 1278, 400, { path: "B.typ" }).target?.label).toBe(
      "Open in the right sidebar",
    )
  })

  it("shows a file that is open where it is dropped, and keeps it", () => {
    const state = twoPanels()
    const moved = over(state, 1050, 400, { path: "A.typ" })
    expect(titles(opened(state, moved))).toEqual([
      ["B.typ"],
      ["C.typ", "A.typ"],
    ])

    // On its own panel it only comes to the front.
    const shown = over(state, 600, 400, { path: "A.typ" })
    expect(shown.target?.label).toBe("Open here")
    const next = opened(state, shown)
    expect(titles(next)).toEqual(titles(state))
    expect(next.main.panels[0].activeTabId).toBe("A.typ")
    expect(next.focusedPanelId).toBe(state.main.panels[0].id)
  })
})
