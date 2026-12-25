// Rocky: how a zone's panels tile its area (ADR-0028), and where every panel
// of the window is. Pure geometry: the app renders panels from it, and a tab
// drag measures the layout a drop would give with it, so a preview shows the
// place a tab really takes.

import type { LayoutState, Panel, SidebarEdge, Zone } from "./layout.ts"
import {
  type Axis,
  defaultSidebarSize,
  fitted,
  middleComfort,
  middleMinimum,
  minimumPx,
  panelMinimum,
  SIDEBAR_SHRINK,
  sidebarMinimum,
} from "./layout-size.ts"

/** The edges in the order their sidebars are laid out. */
const EDGES = ["left", "right", "top", "bottom"] as const

/** A zone of the window: the main one or an edge's sidebar. */
export type ZoneKey = "main" | SidebarEdge

/** A side of a panel, where a split puts a new one. */
export type Side = "left" | "right" | "top" | "bottom"

/** A part of a zone's area: one panel, or parts side by side. */
export type Tile = {
  /** Its weight among its siblings once resized; 1 when absent. */
  size?: number
} & (
  | { panelId: string }
  | {
      /** `row` puts the parts left to right, `column` top to bottom. */
      axis: "row" | "column"
      tiles: Tile[]
    }
)

/** The weights of the tiles in the group at `path` of a zone's tiling. */
export interface TileSizes {
  zone: ZoneKey
  /** The index of the child to take at each level, from the zone's root. */
  path: readonly number[]
  /** One weight for each tile; undefined gives back the even share. */
  sizes: readonly (number | undefined)[]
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

/** `tile` taking `size` as its weight, or none. */
function weighing(tile: Tile, size: number | undefined): Tile {
  const { size: _, ...rest } = tile
  return size === undefined ? rest : { ...rest, size }
}

/** `tile` with only the panels in `ids`, and no level holding a single part. */
function pruned(tile: Tile, ids: ReadonlySet<string>): Tile | undefined {
  if ("panelId" in tile) return ids.has(tile.panelId) ? tile : undefined
  const tiles = tile.tiles.flatMap((part) => pruned(part, ids) ?? [])
  if (tiles.length > 1) return { ...tile, tiles }
  // The part left alone takes the place of the whole.
  return tiles[0] && weighing(tiles[0], tile.size)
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
  const tiles = own ? [weighing(own, undefined), ...rest] : rest
  return tiles.length === 1 ? tiles[0] : { axis: defaultAxis(key), tiles }
}

function split(tile: Tile, targetId: string, id: string, side: Side): Tile {
  if ("panelId" in tile) {
    if (tile.panelId !== targetId) return tile
    // The two take the target's place, half of it each.
    const fresh = { panelId: id }
    const target = { panelId: targetId }
    return {
      ...(tile.size === undefined ? {} : { size: tile.size }),
      axis: side === "left" || side === "right" ? "row" : "column",
      tiles:
        side === "left" || side === "top" ? [fresh, target] : [target, fresh],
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

/** The zone with the tiles of one group resized. */
export function resizeZone<Z extends Zone>(
  zone: Z,
  { zone: key, path, sizes }: TileSizes,
): Z {
  const resize = (tile: Tile, [at, ...deeper]: readonly number[]): Tile => {
    if ("panelId" in tile) return tile
    return {
      ...tile,
      tiles: tile.tiles.map((part, index) => {
        if (at === undefined) return weighing(part, sizes[index])
        return index === at ? resize(part, deeper) : part
      }),
    }
  }
  return { ...zone, tiling: resize(zoneTiling(zone, key), path) }
}

/** The most panels that lie along `axis` anywhere in `tile`. */
export function tilesAcross(tile: Tile, axis: "row" | "column"): number {
  if ("panelId" in tile) return 1
  const counts = tile.tiles.map((part) => tilesAcross(part, axis))
  return tile.axis === axis
    ? counts.reduce((sum, count) => sum + count, 0)
    : Math.max(...counts)
}

/** The thickness of the line between two zones or tiles, in pixels. */
export const DIVIDER = 1

/** The line between two tiles of a group. */
export interface DividerPlace {
  axis: Axis
  rect: Rect
  /** The group its tiles are in (see `TileSizes.path`). */
  path: readonly number[]
  /** The index in the group of the tile before it. */
  before: number
  /** The sizes of the group's tiles along `axis`, in pixels. */
  sizes: readonly number[]
  /** The group's weights. */
  weights: readonly number[]
  /** The panels on both sides of it, the last before and the first after. */
  between: readonly [string, string]
}

/** Where the panels of `tile`, and the lines between them, are in `area`. */
export function tileRects(
  tile: Tile,
  area: Rect,
): { panels: Map<string, Rect>; dividers: DividerPlace[] } {
  const panels = new Map<string, Rect>()
  const dividers: DividerPlace[] = []
  const place = (part: Tile, rect: Rect, path: readonly number[]) => {
    if ("panelId" in part) {
      panels.set(part.panelId, rect)
      return
    }
    const { tiles } = part
    const axis = part.axis === "row" ? "x" : "y"
    const total =
      (axis === "x" ? rect.width : rect.height) - DIVIDER * (tiles.length - 1)
    const min = minimumPx(panelMinimum(axis, tiles.length), Math.max(0, total))
    const weights = tiles.map(({ size }) => size ?? 1)
    const sizes = fitted(
      weights.map((grow) => ({ basis: 0, grow, shrink: 1, min })),
      Math.max(0, total),
    )
    let start = axis === "x" ? rect.x : rect.y
    const strip = (size: number): Rect =>
      axis === "x"
        ? { ...rect, x: start, width: size }
        : { ...rect, y: start, height: size }
    tiles.forEach((child, index) => {
      if (index > 0) {
        dividers.push({
          axis,
          rect: strip(DIVIDER),
          path,
          before: index - 1,
          sizes,
          weights,
          between: [
            tilePanelIds(tiles[index - 1]).at(-1) ?? "",
            tilePanelIds(child)[0],
          ],
        })
        start += DIVIDER
      }
      place(child, strip(sizes[index]), [...path, index])
      start += sizes[index]
    })
  }
  place(tile, area, [])
  return { panels, dividers }
}

/** The panel in a tiling's top right corner. */
export function cornerPanel(tile: Tile): string {
  if ("panelId" in tile) return tile.panelId
  return cornerPanel(tile.tiles.at(tile.axis === "row" ? -1 : 0)!)
}

/** The panels along a tiling's top, whose tab strips are its top row. */
export function topPanels(tile: Tile): string[] {
  if ("panelId" in tile) return [tile.panelId]
  return tile.axis === "row"
    ? tile.tiles.flatMap(topPanels)
    : topPanels(tile.tiles[0]!)
}

/** The width of the ribbon on the window's left side, in pixels. */
export const RIBBON = 44

/** What a layout is measured in. */
export interface WindowFrame {
  /** The whole viewport. */
  window: Rect
  /** The area beside the ribbon, which the zones fill. */
  body: Rect
  /** What the main zone keeps for itself above and below its panels. */
  mainInsets: { top: number; bottom: number }
  /** Phones: sidebars are drawers and the main zone shows one panel. */
  narrow: boolean
  /** Phones: the edge whose drawer is open, over everything else. */
  drawer?: SidebarEdge
  /** Phones: the main panel on screen while a drawer's panel has the focus. */
  shown?: string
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
  const line = 1
  switch (edge) {
    case "left":
      // The ribbon is in the drawer, before its panels.
      return {
        ...window,
        x: window.x + RIBBON,
        width: width - RIBBON - line,
      }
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
  const open = (edge: SidebarEdge) =>
    !narrow && state.sidebars[edge]?.collapsed === false
  /** What an open sidebar takes besides its panels: the line. */
  const chrome = (edge: SidebarEdge) => (open(edge) ? DIVIDER : 0)

  /** The areas two opposite sidebars and the middle get along one axis. */
  const along = (
    axis: Axis,
    [first, second]: readonly [SidebarEdge, SidebarEdge],
    start: number,
    total: number,
    middleColumns: number,
  ) => {
    const sidebar = (edge: SidebarEdge) => {
      const zone = state.sidebars[edge]
      if (!zone || !open(edge)) return { basis: 0, grow: 0, shrink: 0, min: 0 }
      const columns = tilesAcross(zoneTiling(zone, edge), "row")
      return {
        basis: zone.size ?? defaultSidebarSize(edge),
        grow: 0,
        shrink: SIDEBAR_SHRINK,
        min: minimumPx(sidebarMinimum(edge, columns), total),
      }
    }
    const [before, middle, after] = fitted(
      [
        sidebar(first),
        {
          basis: middleComfort(axis, middleColumns),
          grow: 1,
          shrink: 1,
          min: minimumPx(middleMinimum(axis), total),
        },
        sidebar(second),
      ],
      total - chrome(first) - chrome(second),
    )
    const from = start + chrome(first) + before
    return {
      before: { from: start, size: before },
      middle: { from, size: middle },
      after: { from: from + middle + DIVIDER, size: after },
    }
  }

  const columns = narrow
    ? 1
    : tilesAcross(zoneTiling(state.main, "main"), "row")
  const down = along("y", ["top", "bottom"], body.y, body.height, 1)
  const across = along("x", ["left", "right"], body.x, body.width, columns)
  const row = { y: down.middle.from, height: down.middle.size }
  const zones: WindowRects["zones"] = {
    main: {
      x: across.middle.from,
      width: across.middle.size,
      y: row.y + frame.mainInsets.top,
      height: row.height - frame.mainInsets.top - frame.mainInsets.bottom,
    },
  }
  if (open("left")) {
    zones.left = { ...row, x: across.before.from, width: across.before.size }
  }
  if (open("right")) {
    zones.right = { ...row, x: across.after.from, width: across.after.size }
  }
  if (open("top")) {
    zones.top = { ...body, y: down.before.from, height: down.before.size }
  }
  if (open("bottom")) {
    zones.bottom = { ...body, y: down.after.from, height: down.after.size }
  }
  if (narrow && drawer && state.sidebars[drawer]) {
    zones[drawer] = drawerRect(drawer, frame.window)
  }

  const panels = new Map<string, Rect>()
  for (const key of ["main", ...EDGES] as const) {
    const area = zones[key]
    const zone = key === "main" ? state.main : state.sidebars[key]
    if (!area || !zone) continue
    if (key === "main" && narrow) {
      const shown =
        zone.panels.find((panel) => panel.id === state.focusedPanelId) ??
        zone.panels.find((panel) => panel.id === frame.shown) ??
        zone.panels[0]
      panels.set(shown.id, area)
      continue
    }
    for (const [id, rect] of tileRects(zoneTiling(zone, key), area).panels) {
      panels.set(id, rect)
    }
  }
  return { zones, panels }
}
