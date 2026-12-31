import type { TreeNode, WindowPlace } from "@rocky/client"

import {
  freeCopyId,
  initialLayout,
  layoutPanels,
  newExtraToolTab,
  newNewTab,
  newPanel,
  newPanelWith,
  newTerminalTab,
  newWebPageTab,
  onlyNewTab,
  permanentToolTab,
  pluginFileTabId,
  SIDEBAR_EDGES,
  type LayoutState,
  type Panel,
  type SidebarEdge,
  type Tab,
  type ToolDefault,
  type ToolId,
  type Zone,
} from "./layout.ts"
import { readSize } from "./layout-size.ts"
import { mapRenamedPath, noteNameOf } from "./paths.ts"
import { TERMINAL_PLUGIN_ID, WEB_PAGE_PLUGIN_ID } from "./plugins.ts"
import { type Tile, type ZoneKey, zoneTiling } from "./tiling.ts"
import { isWebUrl } from "./web-address.ts"
import type { OpenedNote } from "./vault-sidebar.tsx"

/**
 * The layout a vault keeps in `.rocky/layout.json` (ADR-0028, issue #87): its
 * zones, panels, tabs, sizes and which sidebars are collapsed. Pure and
 * defensive: the file belongs to the user's vault, so anything unreadable,
 * from an older or newer Rocky or edited by hand, gives the default layout instead of an
 * error, and tabs whose file is gone are dropped.
 *
 * A note tab is saved by its path only; its text is read from the vault on
 * restore. The sample tab is never saved. A vault with nothing open is saved as
 * one empty panel, which shows a New tab.
 */

/** The version of the saved shape; a different one is not restored. */
export const LAYOUT_VERSION = 1

type SavedTab =
  | { type: "note"; path: string; temporary?: true }
  | {
      type: "plugin-file"
      pluginId: string
      documentType: string
      path: string
      /** A Typst note shown as its raw source (issue #92). */
      source?: boolean
      /** Absent from layouts saved before there were temporary tabs. */
      temporary?: true
    }
  | {
      type: "tool"
      toolId: ToolId
      permanent: boolean
      query?: string
      root?: string
    }
  | { type: "web-page"; url: string }
  | { type: "terminal"; cwd: string }
  | { type: "new-tab" }

type SavedPanel = {
  tabs: SavedTab[]
  /** The index in `tabs` of the tab showing. */
  active?: number
}

/** A `Tile`, its panels named by their index in the saved zone. */
type SavedTile = { size?: number } & (
  | { panel: number }
  | { axis: "row" | "column"; tiles: SavedTile[] }
)

type SavedZone = {
  panels: SavedPanel[]
  /** How the panels tile the zone; absent until one is split or resized. */
  tiling?: SavedTile
}

type SavedSidebar = SavedZone & {
  collapsed: boolean
  /** Pixels across its edge, once resized. */
  size?: number
}

/** The largest sizes read back: more was not made by a divider. */
const MAX_TILE_SIZE = 1_000
const MAX_SIDEBAR_SIZE = 10_000

/** A `size` to spread into a saved or restored object, if there is one. */
function sized(size: number | undefined): { size?: number } {
  return size === undefined ? {} : { size }
}

type FocusZone = "main" | SidebarEdge

type SavedLayout = {
  version: typeof LAYOUT_VERSION
  main: SavedZone
  sidebars: Partial<Record<SidebarEdge, SavedSidebar>>
  /** The focused panel: its zone and its index in that zone. */
  focus?: { zone: FocusZone; panel: number }
  /** The windows beside the main one; absent when there are none. */
  windows?: SavedWindow[]
}

/** A window beside the main one (ADR-0046): a main zone and where it was. */
export type SavedWindow = {
  main: SavedZone
  /** The index of the focused panel. */
  focus?: number
  place?: WindowPlace
}

/** What the vault has on restore, for tabs to be checked against. */
export type RestoreContext = {
  /** The notes that still exist, as `openedNote`s with their current text. */
  notes: ReadonlyMap<string, OpenedNote>
  /**
   * The paths of the files that still exist, notes included: a plugin may
   * show a note (its source), and not only other files.
   */
  files: ReadonlySet<string>
  /** The paths of the folders that still exist; an extra file tree's root must be one. */
  folders: ReadonlySet<string>
  /** Whether this vault and host support terminals. */
  terminalsAvailable?: boolean
  /** Whether a plugin is on in this vault. */
  pluginEnabled: (pluginId: string) => boolean
  /**
   * The tools the enabled plugins register (ADR-0029): each must have a
   * permanent instance, and a saved tool tab of any other tool is dropped.
   */
  tools: readonly ToolDefault[]
}

/** `temporary` to spread into a saved or restored tab, if it is that. */
function temporarily(temporary: unknown): { temporary?: true } {
  return temporary === true ? { temporary } : {}
}

function savedTab(tab: Tab): SavedTab | undefined {
  const { content } = tab
  switch (content.type) {
    case "note":
      // The sample tab has no file behind it.
      return content.note.path
        ? {
            type: "note",
            path: content.note.path,
            ...temporarily(tab.temporary),
          }
        : undefined
    case "plugin-file":
      if (content.file.outside) return undefined
      return {
        type: "plugin-file",
        pluginId: content.pluginId,
        documentType: content.documentType,
        path: content.file.path,
        ...(content.source ? { source: true } : {}),
        ...temporarily(tab.temporary),
      }
    case "tool":
      return {
        type: "tool",
        toolId: content.toolId,
        permanent: content.permanent,
        ...(content.query ? { query: content.query } : {}),
        ...(content.root ? { root: content.root } : {}),
      }
    case "terminal":
      return { type: "terminal", cwd: content.cwd }
    case "web-page":
      return { type: "web-page", url: content.url }
    case "new-tab":
      return { type: "new-tab" }
  }
}

function savedPanel(panel: Panel): SavedPanel {
  const tabs: SavedTab[] = []
  let active: number | undefined
  for (const tab of panel.tabs) {
    const saved = savedTab(tab)
    if (!saved) continue
    if (tab.id === panel.activeTabId) active = tabs.length
    tabs.push(saved)
  }
  return active === undefined ? { tabs } : { tabs, active }
}

function savedZone(zone: Zone, key: ZoneKey): SavedZone {
  const panels = zone.panels.map(savedPanel)
  if (!zone.tiling || panels.length < 2) return { panels }
  const save = (tile: Tile): SavedTile => ({
    ...("panelId" in tile
      ? { panel: zone.panels.findIndex(({ id }) => id === tile.panelId) }
      : { axis: tile.axis, tiles: tile.tiles.map(save) }),
    ...sized(tile.size),
  })
  return { panels, tiling: save(zoneTiling(zone, key)) }
}

/**
 * The text to keep in `.rocky/layout.json` for `state`, with the windows
 * beside it.
 */
export function serializeLayout(
  state: LayoutState,
  windows: readonly SavedWindow[] = [],
): string {
  const sidebars: SavedLayout["sidebars"] = {}
  for (const edge of SIDEBAR_EDGES) {
    const sidebar = state.sidebars[edge]
    if (sidebar) {
      sidebars[edge] = {
        collapsed: sidebar.collapsed,
        ...sized(sidebar.size),
        ...savedZone(sidebar, edge),
      }
    }
  }
  let focus: SavedLayout["focus"]
  const zones: [FocusZone, Panel[]][] = [
    ["main", state.main.panels],
    ...SIDEBAR_EDGES.flatMap((edge): [SidebarEdge, Panel[]][] => {
      const sidebar = state.sidebars[edge]
      return sidebar ? [[edge, sidebar.panels]] : []
    }),
  ]
  for (const [zone, panels] of zones) {
    const index = panels.findIndex((panel) => panel.id === state.focusedPanelId)
    if (index >= 0) focus = { zone, panel: index }
  }
  const saved: SavedLayout = {
    version: LAYOUT_VERSION,
    main: onlyNewTab(state.main.panels)
      ? { panels: [{ tabs: [] }] }
      : savedZone(state.main, "main"),
    sidebars,
    ...(focus ? { focus } : {}),
    ...(windows.length > 0 ? { windows: [...windows] } : {}),
  }
  return textOf(saved)
}

function textOf(saved: SavedLayout): string {
  return `${JSON.stringify(saved, null, 2)}\n`
}

/** The windows beside the main one that the layout `text` has. */
export function savedWindows(text: string | null): SavedWindow[] {
  return parse(text)?.windows ?? []
}

/** What is saved of a window whose own layout is `text`. */
export function windowOf(
  text: string,
  place: WindowPlace | undefined,
): SavedWindow | undefined {
  const saved = parse(text)
  if (!saved) return undefined
  const { main, focus } = saved
  return {
    main,
    ...(focus?.zone === "main" ? { focus: focus.panel } : {}),
    ...(place ? { place } : {}),
  }
}

/** The layout of the window that was saved as `window`: `windowOf` undone. */
export function windowLayout({ main, focus }: SavedWindow): string {
  return textOf({
    version: LAYOUT_VERSION,
    main,
    sidebars: {},
    ...(focus === undefined ? {} : { focus: { zone: "main", panel: focus } }),
  })
}

/** A window with nothing in it yet. */
export function emptyWindow(place?: WindowPlace): SavedWindow {
  return {
    main: { panels: [{ tabs: [], active: 0 }] },
    ...(place ? { place } : {}),
  }
}

/** A window with the file at `path` alone: a note, or what a plugin opens. */
export function fileWindow(
  path: string,
  type?: { pluginId: string; documentType: string },
): SavedWindow {
  const tab: SavedTab = type
    ? { type: "plugin-file", ...type, path }
    : { type: "note", path }
  return { main: { panels: [{ tabs: [tab], active: 0 }] } }
}

type Renames = readonly { from: string; to: string }[]

/** Where the file at `path` is after `renames`. */
export const renamedPath = (path: string, renames: Renames): string =>
  renames.reduce(
    (at, { from, to }) => mapRenamedPath(at, from, to)?.path ?? at,
    path,
  )

/** `window` after `renames`, with its files where they are then. */
export function movedWindow(window: SavedWindow, renames: Renames) {
  const panels = window.main.panels.map((panel) => ({
    ...panel,
    tabs: panel.tabs.map((tab) =>
      "path" in tab ? { ...tab, path: renamedPath(tab.path, renames) } : tab,
    ),
  }))
  return { ...window, main: { ...window.main, panels } }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isTool(value: unknown): value is ToolId {
  return typeof value === "string" && value.length > 0
}

function readTab(value: unknown): SavedTab | undefined {
  if (!isRecord(value)) return undefined
  if (value.type === "note" && typeof value.path === "string") {
    return {
      type: "note",
      path: value.path,
      ...temporarily(value.temporary),
    }
  }
  if (
    value.type === "plugin-file" &&
    typeof value.pluginId === "string" &&
    typeof value.documentType === "string" &&
    typeof value.path === "string"
  ) {
    return {
      type: "plugin-file",
      pluginId: value.pluginId,
      documentType: value.documentType,
      path: value.path,
      ...(value.source === true ? { source: true } : {}),
      ...temporarily(value.temporary),
    }
  }
  if (
    value.type === "tool" &&
    isTool(value.toolId) &&
    typeof value.permanent === "boolean"
  ) {
    return {
      type: "tool",
      toolId: value.toolId,
      permanent: value.permanent,
      ...(typeof value.query === "string" ? { query: value.query } : {}),
      ...(typeof value.root === "string" ? { root: value.root } : {}),
    }
  }
  if (value.type === "terminal" && typeof value.cwd === "string") {
    return { type: "terminal", cwd: value.cwd }
  }
  if (value.type === "new-tab") return { type: "new-tab" }
  // A page address is kept only when it is a web one: the file is the
  // vault's, so it could name anything.
  if (value.type === "web-page" && typeof value.url === "string") {
    return isWebUrl(value.url) || value.url === ""
      ? { type: "web-page", url: value.url }
      : undefined
  }
  // A tab type this version does not know is dropped, not an error.
  return undefined
}

function readPanels(value: unknown): SavedPanel[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.panels)) return undefined
  const panels: SavedPanel[] = []
  for (const panel of value.panels) {
    if (!isRecord(panel) || !Array.isArray(panel.tabs)) return undefined
    // The index counts saved tabs, so unreadable ones keep their place until
    // restore and the active tab stays the one that was showing.
    const raw: unknown[] = panel.tabs
    const tabs: SavedTab[] = []
    let active: number | undefined
    raw.forEach((tab, index) => {
      const read = readTab(tab)
      if (index === panel.active) active = tabs.length
      if (read) tabs.push(read)
    })
    panels.push(active === undefined ? { tabs } : { tabs, active })
  }
  return panels
}

/**
 * A zone's saved tiling, or undefined when it is not a tree that names each
 * of the zone's `count` panels once: the zone then lines its panels up.
 */
function readTiling(value: unknown, count: number): SavedTile | undefined {
  const seen = new Set<number>()
  const read = (tile: unknown): SavedTile | undefined => {
    if (!isRecord(tile)) return undefined
    const size = sized(readSize(tile.size, MAX_TILE_SIZE))
    const { panel } = tile
    if (typeof panel === "number") {
      if (!Number.isInteger(panel) || panel < 0 || panel >= count) {
        return undefined
      }
      if (seen.has(panel)) return undefined
      seen.add(panel)
      return { panel, ...size }
    }
    if (!Array.isArray(tile.tiles)) return undefined
    if (tile.axis !== "row" && tile.axis !== "column") return undefined
    const tiles = tile.tiles.map(read)
    if (tiles.length < 2 || tiles.includes(undefined)) return undefined
    return { axis: tile.axis, tiles: tiles as SavedTile[], ...size }
  }
  const tiling = read(value)
  return seen.size === count ? tiling : undefined
}

function readZone(value: unknown): SavedZone | undefined {
  const panels = readPanels(value)
  if (!panels || !isRecord(value)) return undefined
  const tiling = readTiling(value.tiling, panels.length)
  return tiling === undefined ? { panels } : { panels, tiling }
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value)

function readPlace(value: unknown): WindowPlace | undefined {
  if (!isRecord(value)) return undefined
  const { width, height, x, y } = value
  if (!isNumber(width) || !isNumber(height)) return undefined
  return {
    width,
    height,
    ...(isNumber(x) && isNumber(y) ? { x, y } : {}),
    maximized: value.maximized === true,
  }
}

function readWindows(value: unknown): SavedWindow[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((window: unknown) => {
    const main = isRecord(window) ? readZone(window.main) : undefined
    if (!main || !isRecord(window)) return []
    const place = readPlace(window.place)
    return [
      {
        main,
        ...(typeof window.focus === "number" ? { focus: window.focus } : {}),
        ...(place ? { place } : {}),
      },
    ]
  })
}

function parse(text: string | null): SavedLayout | undefined {
  if (!text) return undefined
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(value) || value.version !== LAYOUT_VERSION) return undefined
  const main = readZone(value.main)
  if (!main || !isRecord(value.sidebars)) return undefined
  const sidebars: SavedLayout["sidebars"] = {}
  for (const edge of SIDEBAR_EDGES) {
    const zone = value.sidebars[edge]
    if (zone === undefined) continue
    const read = readZone(zone)
    if (!read || !isRecord(zone)) return undefined
    sidebars[edge] = {
      ...read,
      collapsed: zone.collapsed === true,
      ...sized(readSize(zone.size, MAX_SIDEBAR_SIZE)),
    }
  }
  const focus = value.focus
  const windows = readWindows(value.windows)
  return {
    version: LAYOUT_VERSION,
    main,
    sidebars,
    ...(isRecord(focus) &&
    typeof focus.panel === "number" &&
    (focus.zone === "main" || SIDEBAR_EDGES.some((edge) => edge === focus.zone))
      ? {
          focus: {
            zone: focus.zone as FocusZone,
            panel: focus.panel,
          },
        }
      : {}),
    ...(windows.length > 0 ? { windows } : {}),
  }
}

/** The notes, other files and folders a vault's tree holds, by path. */
export function vaultPaths(tree: TreeNode): {
  notes: Set<string>
  files: Set<string>
  folders: Set<string>
} {
  const paths = {
    notes: new Set<string>(),
    files: new Set<string>(),
    folders: new Set<string>(),
  }
  const visit = (node: TreeNode) => {
    if (node.path) {
      if (node.kind === "note") paths.notes.add(node.path)
      else if (node.kind === "file") paths.files.add(node.path)
      else paths.folders.add(node.path)
    }
    if (node.folderNote) paths.notes.add(node.folderNote)
    node.children.forEach(visit)
  }
  visit(tree)
  return paths
}

/**
 * The note and file paths a saved layout needs the vault to resolve before
 * it can be restored: read the notes' text, check the files exist.
 */
export function savedPaths(text: string | null): {
  notes: string[]
  files: string[]
} {
  const saved = parse(text)
  const paths = { notes: [] as string[], files: [] as string[] }
  if (!saved) return paths
  const zones = [saved.main, ...Object.values(saved.sidebars)]
  for (const zone of zones) {
    for (const panel of zone?.panels ?? []) {
      for (const tab of panel.tabs) {
        if (tab.type === "note") paths.notes.push(tab.path)
        else if (tab.type === "plugin-file") paths.files.push(tab.path)
      }
    }
  }
  return paths
}

/**
 * Rebuilds a panel from its saved tabs, dropping what `context` no longer
 * has. `placed` collects tab ids so no two tabs have the same one.
 */
function restorePanel(
  saved: SavedPanel,
  context: RestoreContext,
  placed: Set<string>,
): Panel {
  const panel = newPanel()
  let activeAt: number | undefined
  let before = 0
  saved.tabs.forEach((tab, index) => {
    const restored = restoreTab(tab, context, placed)
    if (restored) {
      panel.tabs.push(restored)
      placed.add(restored.id)
    }
    if (index === saved.active) {
      activeAt = restored ? panel.tabs.length - 1 : undefined
      before = panel.tabs.length
    }
  })
  if (saved.active !== undefined && panel.tabs.length > 0) {
    // A dropped active tab hands over to the one now at its place.
    panel.activeTabId =
      panel.tabs[activeAt ?? Math.min(before, panel.tabs.length - 1)].id
  } else if (panel.tabs.length > 0) {
    panel.activeTabId = panel.tabs[0].id
  }
  return panel
}

/** The id of a file's tab: one of its own when the file has a tab already. */
function freeId(id: string, placed: ReadonlySet<string>): string {
  return placed.has(id) ? freeCopyId(id, placed) : id
}

function restoreTab(
  tab: SavedTab,
  context: RestoreContext,
  placed: ReadonlySet<string>,
): Tab | undefined {
  switch (tab.type) {
    case "note": {
      const note = context.notes.get(tab.path)
      if (!note) return undefined
      return {
        id: freeId(tab.path, placed),
        ...temporarily(tab.temporary),
        content: {
          type: "note",
          note: { ...note, name: note.name || noteNameOf(tab.path) },
        },
      }
    }
    case "plugin-file": {
      const id = pluginFileTabId(tab.path, tab.source)
      if (
        !context.files.has(tab.path) ||
        !context.pluginEnabled(tab.pluginId)
      ) {
        return undefined
      }
      return {
        id: freeId(id, placed),
        ...temporarily(tab.temporary),
        content: {
          type: "plugin-file",
          pluginId: tab.pluginId,
          documentType: tab.documentType,
          ...(tab.source ? { source: true } : {}),
          file: {
            path: tab.path,
            name: tab.path.slice(tab.path.lastIndexOf("/") + 1),
          },
        },
      }
    }
    case "terminal":
      return context.terminalsAvailable &&
        context.pluginEnabled(TERMINAL_PLUGIN_ID)
        ? newTerminalTab(context.folders.has(tab.cwd) ? tab.cwd : "")
        : undefined
    case "web-page":
      return context.pluginEnabled(WEB_PAGE_PLUGIN_ID)
        ? newWebPageTab(tab.url)
        : undefined
    case "new-tab":
      return newNewTab()
    case "tool": {
      // A tool whose plugin is off (or gone) loses its tabs.
      const tool = context.tools.find(
        (candidate) => candidate.id === tab.toolId,
      )
      if (!tool) return undefined
      if (tab.permanent) {
        const permanent = permanentToolTab(tab.toolId)
        return placed.has(permanent.id) ? undefined : permanent
      }
      // Only tools that declare it have extra instances (ADR-0028).
      if (!tool.extra) return undefined
      return newExtraToolTab(tab.toolId, {
        type: "tool",
        toolId: tab.toolId,
        permanent: false,
        ...(tab.query ? { query: tab.query } : {}),
        ...(tab.root && context.folders.has(tab.root)
          ? { root: tab.root }
          : {}),
      })
    }
  }
}

/** A saved tiling over the panels restored; `origin` is their saved indexes. */
function restoreTiling(
  saved: SavedTile | undefined,
  panels: Panel[],
  origin: number[],
): { tiling?: Tile } {
  if (saved === undefined) return {}
  const restore = (tile: SavedTile): Tile => ({
    ...("panel" in tile
      ? // A panel that was not restored has no id here; `zoneTiling` skips it.
        { panelId: panels[origin.indexOf(tile.panel)]?.id ?? "" }
      : { axis: tile.axis, tiles: tile.tiles.map(restore) }),
    ...sized(tile.size),
  })
  return { tiling: restore(saved) }
}

/**
 * The layout for a vault whose saved layout is `text` (null when it has
 * none): the saved zones and panels, minus tabs `context` no longer has;
 * else the default layout, each tool on its default edge. A main zone without
 * tabs gets a New tab. A tool missing
 * from the saved layout gets its permanent instance on its default edge, so
 * no tool is ever lost (ADR-0028).
 */
export function restoreLayout(
  text: string | null,
  context: RestoreContext,
): LayoutState {
  const { tools } = context
  const saved = parse(text)
  if (!saved) return initialLayout(tools, newNewTab())

  const placed = new Set<string>()
  const main: Panel[] = []
  const mainOrigin: number[] = []
  saved.main.panels.forEach((panel, index) => {
    const restored = restorePanel(panel, context, placed)
    if (restored.tabs.length > 0) {
      main.push(restored)
      mainOrigin.push(index)
    }
  })
  const sidebars: LayoutState["sidebars"] = {}
  const origins: Partial<Record<SidebarEdge, number[]>> = {}
  for (const edge of SIDEBAR_EDGES) {
    const zone = saved.sidebars[edge]
    if (!zone) continue
    const panels: Panel[] = []
    const origin: number[] = []
    zone.panels.forEach((panel, index) => {
      const restored = restorePanel(panel, context, placed)
      if (restored.tabs.length > 0) {
        panels.push(restored)
        origin.push(index)
      }
    })
    if (panels.length > 0) {
      sidebars[edge] = {
        panels,
        collapsed: zone.collapsed,
        ...sized(zone.size),
        ...restoreTiling(zone.tiling, panels, origin),
      }
      origins[edge] = origin
    }
  }

  // Every tool keeps a permanent instance somewhere (ADR-0028).
  for (const tool of tools) {
    if (placed.has(permanentToolTab(tool.id).id)) continue
    const sidebar = sidebars[tool.defaultEdge]
    if (sidebar) {
      sidebar.panels[0].tabs.push(permanentToolTab(tool.id))
    } else {
      const panel = newPanel()
      panel.tabs = [permanentToolTab(tool.id)]
      panel.activeTabId = panel.tabs[0].id
      sidebars[tool.defaultEdge] = { panels: [panel], collapsed: false }
    }
  }

  const mainPanels = main.length > 0 ? main : [newPanelWith(newNewTab())]
  const state: LayoutState = {
    main: {
      panels: mainPanels,
      ...restoreTiling(saved.main.tiling, mainPanels, mainOrigin),
    },
    sidebars,
    focusedPanelId: mainPanels[0].id,
  }

  // The focus follows the saved panel, or the one now at its place.
  const focus = saved.focus
  if (focus) {
    const zone =
      focus.zone === "main" ? mainPanels : sidebars[focus.zone]?.panels
    const origin = focus.zone === "main" ? mainOrigin : origins[focus.zone]
    if (zone && origin) {
      const kept = origin.findIndex((index) => index >= focus.panel)
      const panel = zone[kept >= 0 ? kept : zone.length - 1]
      if (panel) state.focusedPanelId = panel.id
    }
  }
  // Guard: the focus is always a panel that exists.
  if (!layoutPanels(state).some((panel) => panel.id === state.focusedPanelId)) {
    state.focusedPanelId = mainPanels[0].id
  }
  return state
}
