// Rocky: how a zone's panels tile its area (ADR-0028), and where every panel
// of the window is. Pure geometry: the app renders panels from it, and a tab
// drag measures the layout a drop would give with it, so a preview shows the
// place a tab really takes.

import type { LayoutState, Panel, SidebarEdge, Zone } from "./layout.ts"

/** The edges in the order their sidebars are laid out. */
const EDGES = ["left", "right", "top", "bottom"] as const

/** A zone of the window: the main one or an edge's sidebar. */
export type ZoneKey = "main" | SidebarEdge

/** A side of a panel, where a split puts a new one. */
export type Side = "left" | "right" | "top" | "bottom"

/** A part of a zone's area: one panel, or parts of equal size side by side. */
export type Tile =
  | { panelId: string }
  | {
      /** `row` puts the parts left to right, `column` top to bottom. */
      axis: "row" | "column"
      tiles: Tile[]
    }

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** How a zone that was never split by hand lines its panels up. */
function defaultAxis(key: ZoneKey): "row" | "column" {
  return key === "left" || key === "right" ? "column" : "row"
}

/** `tile` with only the panels in `ids`, and no level holding a single part. */
function pruned(tile: Tile, ids: ReadonlySet<string>): Tile | undefined {
  if ("panelId" in tile) return ids.has(tile.panelId) ? tile : undefined
  const tiles = tile.tiles.flatMap((part) => pruned(part, ids) ?? [])
  return tiles.length > 1 ? { axis: tile.axis, tiles } : tiles[0]
}

/** The ids of the panels in `tile`, in reading order. */
export function tilePanelIds(tile: Tile): string[] {
  return "panelId" in tile ? [tile.panelId] : tile.tiles.flatMap(tilePanelIds)
}

/**
 * The tiling of exactly the zone's panels: its own, less the panels that
 * went away, with any panel it does not place added at the end. A zone
 * without one lines its panels up along its default axis.
 */
export function zoneTiling(zone: Zone, key: ZoneKey): Tile {
  const ids = new Set(zone.panels.map((panel) => panel.id))
  const own = zone.tiling && pruned(zone.tiling, ids)
  const placed = new Set(own ? tilePanelIds(own) : [])
  const rest = zone.panels
    .filter((panel) => !placed.has(panel.id))
    .map((panel): Tile => ({ panelId: panel.id }))
  const tiles = own ? [own, ...rest] : rest
  return tiles.length === 1 ? tiles[0] : { axis: defaultAxis(key), tiles }
}

function split(tile: Tile, targetId: string, id: string, side: Side): Tile {
  if ("panelId" in tile) {
    if (tile.panelId !== targetId) return tile
    const fresh = { panelId: id }
    return {
      axis: side === "left" || side === "right" ? "row" : "column",
      tiles: side === "left" || side === "top" ? [fresh, tile] : [tile, fresh],
    }
  }
  return {
    ...tile,
    tiles: tile.tiles.map((part) => split(part, targetId, id, side)),
  }
}

/** The zone with `panel` taking half of the panel `targetId`, on `side`. */
export function splitZone<Z extends Zone>(
  zone: Z,
  key: ZoneKey,
  targetId: string,
  panel: Panel,
  side: Side,
): Z {
  const at = zone.panels.findIndex((candidate) => candidate.id === targetId)
  if (at === -1) return zone
  const panels = [...zone.panels]
  panels.splice(side === "left" || side === "top" ? at : at + 1, 0, panel)
  return {
    ...zone,
    panels,
    tiling: split(zoneTiling(zone, key), targetId, panel.id, side),
  }
}

/** Where each panel of `tile` is when the whole of it fills `area`. */
export function tileRects(tile: Tile, area: Rect): Map<string, Rect> {
  const rects = new Map<string, Rect>()
  const place = (part: Tile, rect: Rect) => {
    if ("panelId" in part) {
      rects.set(part.panelId, rect)
      return
    }
    const count = part.tiles.length
    part.tiles.forEach((child, index) =>
      place(
        child,
        part.axis === "row"
          ? {
              ...rect,
              x: rect.x + (rect.width * index) / count,
              width: rect.width / count,
            }
          : {
              ...rect,
              y: rect.y + (rect.height * index) / count,
              height: rect.height / count,
            },
      ),
    )
  }
  place(tile, area)
  return rects
}

/** The thickness of a sidebar's collapse handle, in pixels. */
export const SIDEBAR_HANDLE = 24
/** The line between a sidebar and what is next to it. */
export const SIDEBAR_BORDER = 1
/** A left or right sidebar's width, handle and border included. */
export const SIDEBAR_WIDTH = 409
/** A top or bottom sidebar's height, handle and border included. */
export const SIDEBAR_HEIGHT = 256
/** The most of the window one sidebar takes. */
export const SIDEBAR_MAX_SHARE = 0.4

/** What a layout is measured in. */
export interface WindowFrame {
  /** The whole viewport. */
  window: Rect
  /** The area below the app's header, which the zones fill. */
  body: Rect
  /** What the main zone keeps for itself above and below its panels. */
  mainInsets: { top: number; bottom: number }
  /** Phones: sidebars are drawers and the main zone shows one panel. */
  narrow: boolean
  /** Phones: the edge whose drawer is open, over everything else. */
  drawer?: SidebarEdge
}

export interface WindowRects {
  /** The area each showing zone gives its panels. */
  zones: Partial<Record<ZoneKey, Rect>>
  /** Every showing panel. */
  panels: Map<string, Rect>
}

function drawerRect(edge: SidebarEdge, window: Rect): Rect {
  const width = Math.min(window.width * 0.9, 512)
  const height = Math.min(window.height * 0.7, 512)
  const line = SIDEBAR_BORDER
  switch (edge) {
    case "left":
      return { ...window, width: width - line }
    case "right":
      return {
        ...window,
        x: window.x + window.width - width + line,
        width: width - line,
      }
    case "top":
      return { ...window, height: height - line }
    case "bottom":
      return {
        ...window,
        y: window.y + window.height - height + line,
        height: height - line,
      }
  }
}

/** Where every zone and panel of `state` that shows is, in window pixels. */
export function windowRects(
  state: LayoutState,
  frame: WindowFrame,
): WindowRects {
  const { body, narrow, drawer } = frame
  const zones: WindowRects["zones"] = {}
  const size = (edge: SidebarEdge): number => {
    const sidebar = state.sidebars[edge]
    if (!sidebar) return 0
    if (narrow && drawer === edge) return 0
    if (narrow || sidebar.collapsed) return SIDEBAR_HANDLE + SIDEBAR_BORDER
    return edge === "left" || edge === "right"
      ? Math.min(SIDEBAR_WIDTH, body.width * SIDEBAR_MAX_SHARE)
      : Math.min(SIDEBAR_HEIGHT, body.height * SIDEBAR_MAX_SHARE)
  }
  const [left, right, top, bottom] = EDGES.map(size)
  const middle: Rect = {
    x: body.x + left,
    y: body.y + top,
    width: body.width - left - right,
    height: body.height - top - bottom,
  }
  zones.main = {
    ...middle,
    y: middle.y + frame.mainInsets.top,
    height: middle.height - frame.mainInsets.top - frame.mainInsets.bottom,
  }
  const chrome = SIDEBAR_HANDLE + SIDEBAR_BORDER
  for (const edge of EDGES) {
    const sidebar = state.sidebars[edge]
    if (!sidebar) continue
    if (narrow) {
      if (drawer === edge) zones[edge] = drawerRect(edge, frame.window)
      continue
    }
    if (sidebar.collapsed) continue
    // The border faces the main zone; the handle follows the panels.
    if (edge === "left") {
      zones.left = { ...middle, x: body.x, width: left - chrome }
    } else if (edge === "right") {
      zones.right = {
        ...middle,
        x: body.x + body.width - right + SIDEBAR_BORDER,
        width: right - chrome,
      }
    } else if (edge === "top") {
      zones.top = { ...body, height: top - chrome }
    } else {
      zones.bottom = {
        ...body,
        y: body.y + body.height - bottom + SIDEBAR_BORDER,
        height: bottom - chrome,
      }
    }
  }

  const panels = new Map<string, Rect>()
  for (const key of ["main", ...EDGES] as const) {
    const area = zones[key]
    const zone = key === "main" ? state.main : state.sidebars[key]
    if (!area || !zone) continue
    if (key === "main" && narrow) {
      const shown =
        zone.panels.find((panel) => panel.id === state.focusedPanelId) ??
        zone.panels[0]
      panels.set(shown.id, area)
      continue
    }
    for (const [id, rect] of tileRects(zoneTiling(zone, key), area)) {
      panels.set(id, rect)
    }
  }
  return { zones, panels }
}
