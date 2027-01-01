// Rocky: where a dragged tab lands (ADR-0028). One pure function turns the
// pointer's position into the layout action a drop there runs, together with
// what that action really gives: it is run through the layout reducer and the
// result is measured. The preview shows the result and the drop runs the
// action, so the two cannot disagree. What is dragged from the file tree lands
// the same way, and opens there.

import {
  layout,
  layoutPanels,
  SIDEBAR_EDGES,
  tabTitle,
  type LayoutAction,
  type LayoutState,
  type SidebarEdge,
  type Tab,
  type TabPlace,
  type ToolDefault,
} from "./layout.ts"
import {
  type Rect,
  RIBBON,
  type Side,
  type Tile,
  type WindowFrame,
  windowRects,
  type ZoneKey,
  zoneTiling,
} from "./tiling.ts"

export interface Point {
  x: number
  y: number
}

/** A panel's tab strip as it is on screen. */
export interface StripGeometry {
  panelId: string
  /** The whole strip, the empty space after its tabs included. */
  rect: Rect
  /** The part that shows tabs; those scrolled past it are cut off. */
  view: Rect
  vertical: boolean
  /** The tabs, in order. */
  tabs: { id: string; rect: Rect }[]
}

/** Everything a drag measures on screen. */
export interface DropGeometry extends WindowFrame {
  strips: StripGeometry[]
  /** The window has a main zone alone, and gets no sidebars. */
  mainOnly?: boolean
}

/** The part of the window under the pointer, whether or not it takes the tab. */
export type DropRegion =
  | { kind: "strip"; panelId: string; index: number }
  | { kind: "centre"; panelId: string }
  | { kind: "side"; panelId: string; side: Side }
  | { kind: "edge"; edge: SidebarEdge }

/** A place that takes the dragged tab, and what dropping it there gives. */
export interface DropTarget {
  region: DropRegion
  /** The layout action the drop runs. */
  action: LayoutAction
  /** What the drop does, in a few words. */
  label: string
  /** Where the tab's panel will be; for a strip drop, the strip it joins. */
  preview: Rect
  /** Where the tab goes in a strip. */
  line?: Rect
  /** The other panels the drop moves or resizes, as they will be. */
  others: Rect[]
  /** Phones: the drawer that must be open to show the tab after the drop. */
  drawer?: SidebarEdge
}

/** What comes from outside the layout, and opens where it is dropped. */
export interface DragOpens {
  /** The layout action that opens it at a place. */
  action: (at: TabPlace) => LayoutAction
  /**
   * What the content of a panel does with it, in a few words: "Insert link".
   * Undefined when the content takes none, so that it opens there.
   */
  taken: (panelId: string) => string | undefined
  /** It is a tab, which comes from another window. */
  moves?: boolean
}

export interface DropResult {
  region?: DropRegion
  /** What the panel's content does with a drop here, in place of a target. */
  content?: { panelId: string; label: string; preview: Rect }
  /** Absent where a drop would do nothing or is not allowed. */
  target?: DropTarget
  /** Why a drop here is not allowed; absent when it would just do nothing. */
  refused?: string
}

/** How deep the window-edge band is, in pixels. */
export const EDGE_BAND = 20
/** The tab strips are right under the window's top edge, so its band is thin. */
const TOP_BAND = 4
/** Beside an open sidebar, whose own panels take the tab as well. */
const OPEN_BAND = 8
/** How far past a boundary the pointer goes before the target changes. */
export const HYSTERESIS = 8
/** The part of a panel each side takes for a split, and its limits. */
const SIDE_SHARE = 0.3
const SIDE_MIN = 24
const SIDE_MAX = 240
/** That limit where the middle of the panel takes the drop itself. */
const SIDE_MAX_BY_CONTENT = 48
/** The smallest panel a split may make, by the axis it divides. */
const MIN_HEIGHT = 100
const MIN_WIDTH = 160
/** A tool cut to less than this is of little use in a side sidebar. */
const MIN_WIDTH_SIDE_SIDEBAR = 240
/** How far from a panel the pointer may be, such as over a divider. */
const REACH = 32
const LINE = 3

const SIDES: readonly Side[] = ["left", "right", "top", "bottom"]

const SPLIT_LABEL: Record<Side, string> = {
  left: "Split left",
  right: "Split right",
  top: "Split up",
  bottom: "Split down",
}

const OPEN_LABEL: Record<Side, string> = {
  left: "Open to the left",
  right: "Open to the right",
  top: "Open above",
  bottom: "Open below",
}

const EXTRA_PLACE: Record<Side, string> = {
  left: "to the left",
  right: "to the right",
  top: "above",
  bottom: "below",
}

function contains(rect: Rect, point: Point, grow = 0, before = 0): boolean {
  return (
    point.x >= rect.x - grow - before &&
    point.x < rect.x + rect.width + grow &&
    point.y >= rect.y - grow &&
    point.y < rect.y + rect.height + grow
  )
}

function distance(rect: Rect, point: Point): number {
  return Math.max(
    rect.x - point.x,
    point.x - (rect.x + rect.width),
    rect.y - point.y,
    point.y - (rect.y + rect.height),
    0,
  )
}

/** What a layout looks like: panel ids aside, which a drop may renew. */
function arrangement(state: LayoutState): string {
  const describe = (key: ZoneKey) => {
    const zone = key === "main" ? state.main : state.sidebars[key]
    if (!zone) return null
    const outline = (tile: Tile): unknown =>
      "panelId" in tile
        ? zone.panels
            .find((panel) => panel.id === tile.panelId)
            ?.tabs.map((tab) => tab.id)
        : { [tile.axis]: tile.tiles.map(outline) }
    return [
      key,
      key !== "main" && state.sidebars[key]?.collapsed,
      outline(zoneTiling(zone, key)),
    ]
  }
  return JSON.stringify((["main", ...SIDEBAR_EDGES] as const).map(describe))
}

function zoneOf(state: LayoutState, panelId: string): ZoneKey {
  return (
    SIDEBAR_EDGES.find((edge) =>
      state.sidebars[edge]?.panels.some((panel) => panel.id === panelId),
    ) ?? "main"
  )
}

/** Whether a panel split off on `side` in the zone `key` is big enough. */
function fits(panel: Rect, side: Side, key: ZoneKey): boolean {
  if (side === "top" || side === "bottom") return panel.height >= MIN_HEIGHT
  return (
    panel.width >=
    (key === "left" || key === "right" ? MIN_WIDTH_SIDE_SIDEBAR : MIN_WIDTH)
  )
}

function changed(a: Rect | undefined, b: Rect): boolean {
  return (
    !a ||
    Math.abs(a.x - b.x) > 1 ||
    Math.abs(a.y - b.y) > 1 ||
    Math.abs(a.width - b.width) > 1 ||
    Math.abs(a.height - b.height) > 1
  )
}

/** The place in a strip under the pointer, counted in its tabs as they are. */
function stripIndex(
  strip: StripGeometry,
  point: Point,
  previous: DropRegion | undefined,
): number {
  const at = strip.vertical ? point.y : point.x
  const last =
    previous?.kind === "strip" && previous.panelId === strip.panelId
      ? previous.index
      : undefined
  const index = strip.tabs.findIndex(({ rect }, i) => {
    let middle = strip.vertical
      ? rect.y + rect.height / 2
      : rect.x + rect.width / 2
    // The place the pointer is leaving reaches a little past the middle.
    if (last !== undefined) {
      const give = Math.min(
        HYSTERESIS / 2,
        (strip.vertical ? rect.height : rect.width) / 4,
      )
      middle += last <= i ? give : -give
    }
    return at < middle
  })
  return index === -1 ? strip.tabs.length : index
}

function insertionLine(strip: StripGeometry, index: number): Rect {
  const { view, vertical, tabs } = strip
  const before = tabs[index]?.rect
  const after = tabs[index - 1]?.rect
  const start = vertical ? view.y : view.x
  const end = start + (vertical ? view.height : view.width)
  const edge = before
    ? vertical
      ? before.y
      : before.x
    : after
      ? vertical
        ? after.y + after.height
        : after.x + after.width
      : start
  // Centred between the tabs, and always whole inside the strip.
  const at = Math.max(start, Math.min(edge - LINE / 2, end - LINE))
  return vertical
    ? { x: view.x, y: at, width: view.width, height: LINE }
    : { x: at, y: strip.rect.y, width: LINE, height: strip.rect.height }
}

/** The layout action that moves the tab `tabId` to `region`. */
function moveTo(
  region: DropRegion,
  tabId: string,
  extraTools: readonly string[],
): LayoutAction {
  if (region.kind === "edge")
    return { type: "moveTabToEdge", tabId, edge: region.edge }
  const { panelId: toPanelId } = region
  const move = { type: "moveTab", tabId, toPanelId, extraTools } as const
  if (region.kind === "strip") return { ...move, toIndex: region.index }
  if (region.kind === "side")
    return { ...move, beside: true, side: region.side }
  return move
}

/** Where a tab that is dropped on `region` opens. */
export function placeOf(region: DropRegion): TabPlace {
  switch (region.kind) {
    case "edge":
      return { edge: region.edge }
    case "strip":
      return { panelId: region.panelId, index: region.index }
    case "side":
      return { panelId: region.panelId, side: region.side }
    case "centre":
      return { panelId: region.panelId }
  }
}

/**
 * Where the tab `tabId`, or what `opens`, lands when it is dropped at `point`.
 * `previous` is the region the last call gave: its boundaries reach
 * `HYSTERESIS` pixels further, so a pointer resting on one does not flicker
 * between targets.
 */
export function resolveDrop({
  point,
  geometry,
  state,
  tabId,
  opens,
  tools,
  previous,
}: {
  point: Point
  geometry: DropGeometry
  state: LayoutState
  /** The registered tools: they name tabs and say which can have extras. */
  tools: readonly ToolDefault[]
  previous?: DropRegion
} & (
  | { tabId: string; opens?: undefined }
  | { tabId?: undefined; opens: DragOpens }
)): DropResult {
  const tab = layoutPanels(state)
    .flatMap((panel) => panel.tabs)
    .find((candidate) => candidate.id === tabId)
  if ((!tab && !opens) || !contains(geometry.window, point)) return {}

  const now = windowRects(state, geometry)
  const before = arrangement(state)
  const extraTools = tools.filter((tool) => tool.extra).map((tool) => tool.id)
  const permanent = tab?.content.type === "tool" && tab.content.permanent
  const title = tab ? tabTitle(tab, tools) : ""
  // Whether a side was reached whose zone has no room for one more panel.
  let full = false

  /** Runs the drop on `region` and measures it; undefined when it won't fit. */
  const attempt = (region: DropRegion): DropResult | undefined => {
    const action = opens
      ? opens.action(placeOf(region))
      : moveTo(region, tabId, extraTools)
    const next = layout(state, action)
    if (next === state) {
      return { region, refused: `${title} stays in a sidebar` }
    }
    if (arrangement(next) === before) {
      if (!opens || region.kind === "edge") return { region }
      // Opening what is there already brings it to the front.
      if (region.kind === "side") return undefined
    }
    // A move focuses the panel the tab went to.
    const panelId = next.focusedPanelId
    const zone = zoneOf(next, panelId)
    const drawer = geometry.narrow && zone !== "main" ? zone : undefined
    const after = windowRects(next, { ...geometry, drawer })
    const place = after.panels.get(panelId)
    if (!place) return { region }
    if (region.kind === "side") {
      // At the panel cap the reducer joins the strip instead of splitting.
      if (panelId === region.panelId) {
        full = true
        return undefined
      }
      if (!fits(place, region.side, zone)) return undefined
    }
    const copies = permanent && zone === "main"
    const strip =
      region.kind === "strip"
        ? geometry.strips.find((one) => one.panelId === region.panelId)
        : undefined
    return {
      region,
      target: {
        region,
        action,
        label:
          opens && !opens.moves
            ? openLabel(region, state)
            : dropLabel(region, state, copies ? title : undefined),
        preview: strip?.rect ?? place,
        line:
          strip && region.kind === "strip"
            ? insertionLine(strip, region.index)
            : undefined,
        others: strip
          ? []
          : [...after.panels]
              .filter(
                ([id, rect]) =>
                  id !== panelId && changed(now.panels.get(id), rect),
              )
              .map(([, rect]) => rect),
        drawer,
      },
    }
  }

  const at = (region: DropRegion): DropResult => attempt(region) ?? { region }

  const onEdge = (edge: SidebarEdge) => attempt({ kind: "edge", edge })

  /** The bands along the window's edges, the nearest first. */
  const edges = (among: readonly SidebarEdge[]): SidebarEdge[] => {
    if (geometry.mainOnly) return []
    const { body } = geometry
    const depths: Record<SidebarEdge, number> = {
      left: point.x - body.x,
      right: body.x + body.width - point.x,
      top: point.y - body.y,
      bottom: body.y + body.height - point.y,
    }
    return among
      .filter((edge) => {
        const held = previous?.kind === "edge" && previous.edge === edge
        // The ribbon is outside the body, so all of it that is no tab strip
        // is the left edge; an open left sidebar needs no band besides.
        const open =
          !geometry.narrow && state.sidebars[edge]?.collapsed === false
        const band =
          edge === "top"
            ? TOP_BAND
            : !open
              ? EDGE_BAND
              : edge === "left"
                ? 0
                : OPEN_BAND
        return depths[edge] < band + (held ? HYSTERESIS : 0)
      })
      .toSorted((a, b) => depths[a] - depths[b])
  }

  const sideEdge = (): DropResult | undefined =>
    edges(["left", "right", "bottom"])
      .map(onEdge)
      .find((result) => result?.target)

  // An open drawer covers the window: only its own panels are under the
  // pointer, or, beside it, the main zone.
  const drawer = geometry.narrow ? geometry.drawer : undefined
  const drawerArea = drawer && now.zones[drawer]
  const inDrawer =
    drawerArea !== undefined &&
    // The left drawer holds the ribbon as well.
    contains(drawerArea, point, 0, drawer === "left" ? RIBBON : 0)

  if (!inDrawer && edges(["top"]).length > 0) {
    const result = onEdge("top")
    if (result?.target) return result
  }

  const showing = [...now.panels].filter(
    ([id]) => !drawerArea || inDrawer === (zoneOf(state, id) === drawer),
  )
  const shown = new Set(showing.map(([id]) => id))

  // Tab strips come before the other bands, so every place in them works.
  const strip = geometry.strips
    .filter(
      (one) =>
        shown.has(one.panelId) &&
        contains(
          one.rect,
          point,
          previous?.kind === "strip" && previous.panelId === one.panelId
            ? HYSTERESIS / 2
            : 0,
        ),
    )
    .toSorted((a, b) => distance(a.rect, point) - distance(b.rect, point))[0]
  if (strip) {
    const index = stripIndex(strip, point, previous)
    const result = at({ kind: "strip", panelId: strip.panelId, index })
    // The empty end of a strip that has no place for the tab leaves the
    // window's edge to its band; over a tab, a slip must not make a sidebar.
    const overTab = strip.tabs.some(({ rect }) => contains(rect, point))
    if (result.target || overTab) return result
    return (inDrawer ? undefined : sideEdge()) ?? result
  }

  if (!inDrawer) {
    const result = sideEdge()
    if (result) return result
  }

  const previousPanel =
    previous && previous.kind !== "edge" ? previous.panelId : undefined
  const nearest = showing
    .map(([id, rect]) => ({
      id,
      rect,
      away: distance(rect, point) - (id === previousPanel ? HYSTERESIS / 2 : 0),
    }))
    .toSorted((a, b) => a.away - b.away)[0]
  if (!nearest || nearest.away > REACH) return {}

  const key = zoneOf(state, nearest.id)
  const own = state.main.panels
    .concat(SIDEBAR_EDGES.flatMap((edge) => state.sidebars[edge]?.panels ?? []))
    .find((panel) => panel.id === nearest.id)
    ?.tabs.some((candidate) => candidate.id === tabId)

  // The content area, without the tab strip. A vertical strip is in the
  // ribbon, beside the panel rather than in it.
  const area = { ...nearest.rect }
  const bar = geometry.strips.find((one) => one.panelId === nearest.id)
  if (bar && !bar.vertical) {
    area.y += bar.rect.height
    area.height -= bar.rect.height
  }

  const taken = opens?.taken(nearest.id)

  // Each side reaches a part of the way in; the deepest reach wins, and what
  // no side reaches is the centre.
  const inset: Record<Side, number> = {
    left: point.x - area.x,
    right: area.x + area.width - point.x,
    top: point.y - area.y,
    bottom: area.y + area.height - point.y,
  }
  const inside =
    previous?.kind === "centre" || previous?.kind === "side"
      ? previous.panelId === nearest.id
      : false
  const reached = SIDES.map((side) => {
    const size = side === "left" || side === "right" ? area.width : area.height
    const depth = Math.max(
      SIDE_MIN,
      Math.min(taken ? SIDE_MAX_BY_CONTENT : SIDE_MAX, size * SIDE_SHARE),
    )
    const held = previous?.kind === "side" && previous.side === side
    const bias = !inside ? 0 : held ? -HYSTERESIS / 2 : HYSTERESIS / 2
    return { side, reach: (inset[side] + bias) / depth }
  })
    .filter(({ reach }) => reach < 1)
    .toSorted((a, b) => a.reach - b.reach)
  // Phones show one main panel at a time, so there is nothing to split.
  for (const { side } of geometry.narrow && key === "main" ? [] : reached) {
    const result = attempt({ kind: "side", panelId: nearest.id, side })
    if (result) return result
  }

  const centre: DropRegion = { kind: "centre", panelId: nearest.id }
  // Its own panel's centre would only push the tab to the end of the strip.
  if (own) return { region: centre }
  // Near an edge it was to open, not to go in the content.
  if (taken && !full)
    return {
      region: centre,
      content: { panelId: nearest.id, label: taken, preview: nearest.rect },
    }
  return at(centre)
}

/** What dropping something of the file tree on `region` does. */
function openLabel(region: DropRegion, state: LayoutState): string {
  if (region.kind === "side") return OPEN_LABEL[region.side]
  if (region.kind !== "edge") return "Open here"
  return state.sidebars[region.edge]
    ? `Open in the ${region.edge} sidebar`
    : `Open in a new ${region.edge} sidebar`
}

/** What a drop on `region` does; `copied` names a tool it opens another of. */
function dropLabel(
  region: DropRegion,
  state: LayoutState,
  copied: string | undefined,
): string {
  switch (region.kind) {
    case "edge":
      return state.sidebars[region.edge]
        ? `Move to ${region.edge} sidebar`
        : `New ${region.edge} sidebar`
    case "side":
      return copied
        ? `Open another ${copied} ${EXTRA_PLACE[region.side]}`
        : SPLIT_LABEL[region.side]
    default:
      return copied ? `Open another ${copied} here` : "Move here"
  }
}

/** Whether two results show the same thing. */
export function sameDrop(a: DropResult, b: DropResult): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The tab a drag of `tabId` left active in `state`: itself, or its copy. */
export function droppedTab(
  state: LayoutState,
  dragged: Tab,
): { panelId: string; tabId: string } | undefined {
  const panel = layoutPanels(state).find(
    (candidate) => candidate.id === state.focusedPanelId,
  )
  const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId)
  if (!panel || !active) return undefined
  const copy =
    dragged.content.type === "tool" &&
    dragged.content.permanent &&
    active.content.type === "tool" &&
    active.content.toolId === dragged.content.toolId
  return active.id === dragged.id || copy
    ? { panelId: panel.id, tabId: active.id }
    : undefined
}
