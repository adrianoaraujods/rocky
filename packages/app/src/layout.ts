import { mapRenamedPath, noteNameOf } from "./paths.ts"
import { type ChangeOf, mergedText } from "./text-merge.ts"
import {
  resizeZone,
  type Side,
  splitZone,
  type Tile,
  type TileSizes,
  type ZoneKey,
} from "./tiling.ts"
import type { OpenedNote } from "./vault-sidebar.tsx"

export { noteNameOf } from "./paths.ts"

/**
 * The layout state (ADR-0028): a main zone and sidebars keyed by edge, each
 * tiled with panels whose tabs hold notes or tools. Pure state — the UI
 * renders from it and dispatches actions through `layout`. Open tabs are not
 * persisted yet.
 */

/** The tab showing the sample note, there only while no vault is open. */
export const SAMPLE_TAB_ID = "sample"
/**
 * Where the engine has the sample note: in a folder no note of a vault is in,
 * as it stays there while a vault opens.
 */
export const SAMPLE_PATH = ".rocky/Welcome.typ"

/** The title of the sample tab the layout starts with. */
export const SAMPLE_TAB_TITLE = "Welcome to Rocky"

/** The title of a tab that holds nothing yet. */
export const NEW_TAB_TITLE = "New tab"

/** The most panels the main zone may show side by side. */
const MAX_PANELS = 4

/** Whether the main zone has room for one more panel. */
export function canAddPanel(state: LayoutState): boolean {
  return state.main.panels.length < MAX_PANELS
}

/**
 * What the layout needs to know of a tool the plugins register (ADR-0029):
 * where its permanent instance starts, its title and whether it can have
 * extra instances.
 */
export interface ToolDefault {
  id: ToolId
  defaultEdge: SidebarEdge
  name?: string
  /** Present when the tool can open extra, non-permanent instances. */
  extra?: { title: string }
}

/** The id of a tool a plugin contributes. */
export type ToolId = string

/** Tools that can have non-permanent extra instances (ADR-0028). */
export type ExtraToolId = string

/** A note open in a tab. */
export interface NoteContent {
  type: "note"
  /** The note, its text as last read or saved. */
  note: OpenedNote
  /** Edits its editor left behind, and why they could not be saved, if so. */
  unsaved?: { text: string; error?: string }
  /** Bumped when the text is not the tab's own, so its editor takes it. */
  revision?: number
}

/** A file opened through a plugin's document-type contribution. */
export type OpenedPluginFile = {
  path: string
  name: string
  outside?: boolean
}

/** A plugin-contributed document open in a tab. */
export interface PluginFileContent {
  type: "plugin-file"
  pluginId: string
  documentType: string
  file: OpenedPluginFile
  /**
   * True for a Typst note shown as the raw file on disk in the code editor
   * (issue #92). Its tab has its own id, so it lives beside the note's tab.
   */
  source?: boolean
  /** Bumped when the file changed outside the tab, so the view reads it again. */
  revision?: number
}

/** A tool open in a tab. Permanent instances cannot be closed. */
export interface ToolContent {
  type: "tool"
  toolId: ToolId
  permanent: boolean
  /** This search instance's query; other tools leave it undefined. */
  query?: string
  /** This file-tree instance's vault-relative root folder ("" is the vault). */
  root?: string
}

/**
 * A web page open in a tab (issue #101, desktop only): the shell shows it in
 * a child webview that follows the tab's panel. Not a document type: nothing
 * in the vault backs it.
 */
export interface WebPageContent {
  type: "web-page"
  /** The address the page shows, kept as it navigates; "" for a blank tab. */
  url: string
  /** The page's own title, once it has one. */
  title?: string
}

/**
 * A shell session in a tab (issue #99, desktop only). It is not a document
 * type: nothing in the vault backs it. The tab id names the session.
 */
export interface TerminalContent {
  type: "terminal"
  /** The vault folder the shell started in; "" is the vault root. */
  cwd: string
}

/** Nothing yet: the ways to open something, which then takes the tab's place. */
export interface NewTabContent {
  type: "new-tab"
}

/** What a tab shows. */
export type TabContent =
  | NoteContent
  | PluginFileContent
  | ToolContent
  | TerminalContent
  | WebPageContent
  | NewTabContent

/** One open item in a panel. */
export interface Tab {
  /** Stable identity: a note's vault-relative path or a namespaced tool id. */
  id: string
  content: TabContent
  /**
   * The next file opened in the panel takes the tab's place, as its own has not
   * been edited. Only tabs of files have it.
   */
  temporary?: true
  /**
   * What names the tab's view while it stays, when that is not `id`: a plugin's
   * page goes on as it is under a file that was renamed.
   */
  view?: string
}

/** One panel of a zone: a stack of tabs, one showing. */
export interface Panel {
  id: string
  tabs: Tab[]
  /** The tab showing; undefined only while a panel is being made. */
  activeTabId?: string
}

/** A tiled area of the window. */
export interface Zone {
  /** The zone's panels, in reading order. */
  panels: Panel[]
  /**
   * How the panels tile the zone, once a split or a resize has shaped it. Read it with
   * `zoneTiling`, which follows the panels that have come and gone since.
   */
  tiling?: Tile
}

/** The window edges on which a sidebar can live. */
export type SidebarEdge = "left" | "right" | "top" | "bottom"

/** A sidebar zone, which its toggle collapses. */
export interface Sidebar extends Zone {
  collapsed: boolean
  /** Pixels across its edge once resized; the default size when absent. */
  size?: number
}

/** The whole window's layout state. */
export interface LayoutState {
  /** The middle zone; always has at least one panel. */
  main: Zone
  /** Existing sidebars by edge. The initial layout has only the left one. */
  sidebars: Partial<Record<SidebarEdge, Sidebar>>
  /** The main-zone panel new tabs open in and keyboard input targets. */
  focusedPanelId: string
}

/**
 * Where a tab opens: in a panel's strip, at `index` or last; in a fresh panel on
 * one `side` of it, or in the strip after all when the zone is full; in the
 * sidebar of an edge; or "next" to the tab the focused panel shows.
 */
export type TabPlace =
  | { panelId: string; index?: number; side?: Side }
  | { edge: SidebarEdge }
  | "next"

/** What the UI can ask the layout to do. */
export type LayoutAction =
  | {
      type: "openNote"
      note: OpenedNote
      /** The open tab to show it in, when it has more than one. */
      tabId?: string
      /** Open it in a tab that stays, replacing none (a Ctrl+click). */
      keep?: boolean
      /** Open it in a fresh panel, right of the focused one (`showBeside`). */
      beside?: boolean
      /** Open it at a place, where its tab moves if it is open. */
      at?: TabPlace
    }
  | {
      type: "openPluginFile"
      pluginId: string
      documentType: string
      file: OpenedPluginFile
      /** Open a Typst note as raw source (see `PluginFileContent.source`). */
      source?: boolean
      /** Open it in a tab that stays, replacing none (a Ctrl+click). */
      keep?: boolean
      /** Open it in a fresh panel, right of the focused one (`showBeside`). */
      beside?: boolean
      /** Open it at a place, where its tab moves if it is open. */
      at?: TabPlace
    }
  /** The tab is no longer temporary: its file was edited, or the user said so. */
  | { type: "keepTab"; tabId: string }
  | { type: "reloadPluginFile"; path: string }
  | {
      type: "openTerminal"
      /** The new tab's id, from `newTerminalTabId()`. */
      tabId?: string
      /** The vault folder to start in; the vault root by default. */
      cwd?: string
      /** Open it in a fresh panel beside the focused one. */
      beside?: boolean
      /** Where to open it; in the focused panel by default. */
      at?: TabPlace
    }
  | {
      type: "openNewTab"
      /** The main-zone panel to open it in; the focused one by default. */
      panelId?: string
    }
  /** Closes every terminal tab, for a vault that offers none. */
  | { type: "closeTerminals" }
  | {
      type: "openWebPage"
      /** The address to show; a blank tab with an empty address bar if absent. */
      url?: string
      /** Where to open it; in the focused panel by default. */
      at?: TabPlace
    }
  /** A web page navigated: its tab keeps the new address and title. */
  | { type: "webPageChanged"; tabId: string; url?: string; title?: string }
  /** Closes every web page tab, for a plugin that is off or unavailable. */
  | { type: "closeWebPages" }
  | { type: "activateTab"; panelId: string; tabId: string }
  /** Moves an open tab to a fresh panel, right of the focused one. */
  | { type: "showBeside"; tabId: string }
  /**
   * Opens what a tab has once more, in a fresh panel on one side of the tab's:
   * its file, the same page, a terminal in the same folder. The tab stays.
   */
  | {
      type: "splitTab"
      tabId: string
      side: Side
      /** The id of the new tab of a terminal, from `newTerminalTabId()`. */
      terminalId?: string
    }
  /** Shows an open tab at a place, for good. */
  | { type: "placeTab"; tabId: string; at: TabPlace }
  | { type: "focusPanel"; panelId: string }
  /**
   * Not a tool's permanent instance, unless its plugin, `pluginOff`, is off, nor
   * a New tab that is all the main zone has.
   */
  | { type: "closeTab"; tabId: string; pluginOff?: string }
  | { type: "closePath"; path: string }
  | { type: "renamePath"; from: string; to: string }
  | { type: "noteTextSaved"; path: string; text: string }
  | { type: "noteTextLeft"; path: string; text: string; error?: string }
  | { type: "noteRewritten"; path: string; text: string; of: ChangeOf }
  /** The file holds `text`: a save that seemed to fail did write it. */
  | { type: "noteSaveLanded"; path: string; text: string }
  /**
   * Closes the tabs of a plugin that is off, and those of `tools`, the tools
   * that went with it, but for the ids in `except`.
   */
  | {
      type: "closePluginTabs"
      pluginId: string
      tools?: readonly ToolId[]
      except?: readonly string[]
    }
  | { type: "closeAllTabs" }
  | { type: "splitPanel" }
  | { type: "reorderTab"; panelId: string; tabId: string; toIndex: number }
  | {
      type: "moveTab"
      tabId: string
      /** The panel the tab is dropped on. */
      toPanelId: string
      /**
       * The tab's place in the target's strip, counted before the move
       * (clamped). A side drop ignores it.
       */
      toIndex?: number
      /**
       * True for a drop on a panel's side (issue #83): the tab moves to a
       * fresh panel beside the target instead of joining its strip. At the
       * panel cap the tab joins the target's strip, as an open beside does.
       */
      beside?: boolean
      /** Which side of the target a `beside` drop named; right by default. */
      side?: Side
      /**
       * The tools that can have extra instances (`ToolDefault.extra`). A
       * permanent instance dropped into the main zone opens an extra one,
       * for these tools only; for any other the drop is refused.
       */
      extraTools?: readonly ToolId[]
    }
  | {
      type: "moveTabToEdge"
      tabId: string
      /** The window edge whose sidebar receives the tab, creating it if needed. */
      edge: SidebarEdge
    }
  | {
      type: "setSidebarCollapsed"
      collapsed: boolean
      /** Defaults to the MVP's left sidebar. */
      edge?: SidebarEdge
    }
  /** Sets sidebars' sizes in pixels; undefined gives back the default. */
  | {
      type: "resizeSidebars"
      sizes: Partial<Record<SidebarEdge, number | undefined>>
    }
  /** Sets the weights of the tiles a divider lies between. */
  | ({ type: "resizeTiles" } & TileSizes)
  | { type: "activateSidebarTool"; toolId: ToolId }
  /**
   * Makes the layout hold exactly the given tools: a tool new to the layout
   * gets its permanent instance on its default edge, and a tool that is gone
   * (its plugin was turned off) loses every instance.
   */
  | {
      type: "syncTools"
      tools: readonly ToolDefault[]
      except?: readonly string[]
    }
  | {
      type: "openExtraTool"
      toolId: ExtraToolId
      /** The folder a file tree starts at. */
      root?: string
      /** Where to open it; in the focused panel by default. */
      at?: TabPlace
    }
  | { type: "setToolQuery"; tabId: string; query: string }
  | { type: "setToolRoot"; tabId: string; root: string }

/** The tab id of a plugin file: its path, or `source:` + path for a note's source. */
export function pluginFileTabId(path: string, source = false): string {
  return source ? `${SOURCE_TAB_PREFIX}${path}` : path
}

/** That of a file outside the vault, by what the shell knows it as. */
export function selectedFileTabId(path: string): string {
  return `selected:${path}`
}

const SOURCE_TAB_PREFIX = "source:"

/**
 * What the id of a further tab of a file starts with, before the id that its
 * first one has: `/2/Note.typ`. No path in a vault starts with a slash.
 */
const COPY_PREFIX = /^\/\d+\//

/** The id of the first tab of the file that the tab `id` has. */
export function firstTabId(id: string): string {
  return id.replace(COPY_PREFIX, "")
}

/** The id for one more tab of the file in the tab `id`, given all that are `taken`. */
export function freeCopyId(id: string, taken: ReadonlySet<string>): string {
  const first = firstTabId(id)
  let count = 2
  while (taken.has(`/${count}/${first}`)) count++
  return `/${count}/${first}`
}

/** The id that one more tab of the file in the tab `id` gets in `state`. */
export function copyIdFor(state: LayoutState, id: string): string {
  const taken = layoutPanels(state).flatMap(({ tabs }) =>
    tabs.map((tab) => tab.id),
  )
  return freeCopyId(id, new Set(taken))
}

/** The id a tab has once `from` became `to`; its own when that is not its file. */
export function renamedTabId(id: string, from: string, to: string): string {
  const first = firstTabId(id)
  const source = first.startsWith(SOURCE_TAB_PREFIX)
  const path = source ? first.slice(SOURCE_TAB_PREFIX.length) : first
  const renamed = mapRenamedPath(path, from, to)
  if (!renamed) return id
  const copy = id.slice(0, id.length - first.length)
  return copy + pluginFileTabId(renamed.path, source)
}

/** The stable tab id of a built-in tool instance. */
export function toolTabId(toolId: ToolId): string {
  return `tool:${toolId}`
}

/** The note a tab holds, or undefined for a tool tab. */
export function noteOf(tab: Tab): OpenedNote | undefined {
  return tab.content.type === "note" ? tab.content.note : undefined
}

/**
 * The vault path of the note a tab shows: a Typst note's tab, or a Markdown
 * note's editor tab (ADR-0031); undefined for tools and other files.
 */
export function notePathOf(tab: Tab): string | undefined {
  if (tab.content.type === "note") return tab.content.note.path
  if (
    tab.content.type === "plugin-file" &&
    !tab.content.file.outside &&
    (tab.content.documentType === "markdown" ||
      tab.content.documentType === "drawing") &&
    tab.content.source !== true
  ) {
    return tab.content.file.path
  }
  return undefined
}

/** Whether a tab shows a drawing to draw in, not its text. */
export function isDrawingTab(tab: Tab | undefined): boolean {
  return (
    tab?.content.type === "plugin-file" &&
    tab.content.documentType === "drawing" &&
    tab.content.source !== true
  )
}

/**
 * Whether the user can close a tab: a permanent tool stays, and so does a New
 * tab that is all there is in `mainPanels`, the main zone's panels.
 */
export function isClosable(
  { id, content }: Tab,
  mainPanels: readonly Panel[],
): boolean {
  if (content.type === "tool") return !content.permanent
  const only = lonelyTab(mainPanels)
  return !(content.type === "new-tab" && only?.id === id)
}

/** The tab in `panels` when it is the only one. */
function lonelyTab(panels: readonly Panel[]): Tab | undefined {
  return panels.length === 1 && panels[0].tabs.length === 1
    ? panels[0].tabs[0]
    : undefined
}

/** Whether a New tab is all there is in `panels`. */
export function onlyNewTab(panels: readonly Panel[]): boolean {
  return lonelyTab(panels)?.content.type === "new-tab"
}

/** Whether a tab shows a note that has the modes live preview and source. */
export function hasViewModes(tab: Tab | undefined): boolean {
  if (tab?.content.type === "note") return true
  if (tab?.content.type !== "plugin-file" || tab.content.source) return false
  const { pluginId, documentType } = tab.content
  return (
    (pluginId === "markdown" && documentType === "markdown") ||
    // A Typst note opened from outside the vault.
    (pluginId === "core" && documentType === "typst")
  )
}

/** The title shown on a note or tool tab; `tools` names the tool tabs. */
export function tabTitle(
  tab: Tab,
  tools: readonly { id: string; name?: string }[] = [],
): string {
  const { content } = tab
  if (content.type === "note") {
    return content.note.name || SAMPLE_TAB_TITLE
  }
  if (content.type === "plugin-file")
    return content.file.outside
      ? `${content.file.name} (outside vault)`
      : content.file.name
  if (content.type === "terminal") {
    const folder = content.cwd.slice(content.cwd.lastIndexOf("/") + 1)
    return folder ? `Terminal: ${folder}` : "Terminal"
  }
  if (content.type === "web-page") return webPageTitle(content)
  if (content.type === "new-tab") return NEW_TAB_TITLE
  return (
    tools.find((tool) => tool.id === content.toolId)?.name ?? content.toolId
  )
}

/** A web page tab's title: the page's own, else its host, else a blank tab's. */
function webPageTitle(content: WebPageContent): string {
  if (content.title) return content.title
  try {
    return new URL(content.url).host || content.url
  } catch {
    return content.url || "New web page"
  }
}

let nextPanelId = 1
let nextToolInstanceId = 1
let nextTerminalId = 1

/**
 * A fresh terminal tab id. A tab id names a shell, so it is made by whoever
 * dispatches `openTerminal`, never inside the reducer, which React may run
 * twice.
 */
export function newTerminalTabId(): string {
  return `terminal:${nextTerminalId++}`
}

/** A new terminal tab starting in the vault folder `cwd` ("" is the root). */
export function newTerminalTab(cwd = "", id = newTerminalTabId()): Tab {
  return { id, content: { type: "terminal", cwd } }
}

let nextWebPageId = 1

/** A new web page tab showing `url` ("" for a blank one). */
export function newWebPageTab(url = ""): Tab {
  return {
    id: `web:${nextWebPageId++}`,
    content: { type: "web-page", url },
  }
}

let nextNewTabId = 1

/** Another New tab. */
export function newNewTab(): Tab {
  return { id: `new-tab:${nextNewTabId++}`, content: { type: "new-tab" } }
}

/** A fresh, empty panel, to put tabs in: one on screen always has a tab. */
export function newPanel(): Panel {
  return { id: `panel-${nextPanelId++}`, tabs: [] }
}

/** A fresh panel that shows `tab`. */
export function newPanelWith(tab: Tab): Panel {
  return { ...newPanel(), tabs: [tab], activeTabId: tab.id }
}

/** A new non-permanent instance of a tool, copying `source`'s state. */
export function newExtraToolTab(
  toolId: ExtraToolId,
  source?: ToolContent,
): Tab {
  return {
    id: `tool:${toolId}:extra-${nextToolInstanceId++}`,
    content: source
      ? { ...source, permanent: false }
      : { type: "tool", toolId, permanent: false },
  }
}

function focused(panels: Panel[], focusedPanelId: string): Panel {
  return panels.find((panel) => panel.id === focusedPanelId) ?? panels[0]
}

function withMainPanels(state: LayoutState, panels: Panel[]): LayoutState {
  return { ...state, main: { ...state.main, panels } }
}

function zoneEntries(state: LayoutState): [ZoneKey, Zone][] {
  return [
    ["main", state.main],
    ...(["left", "right", "top", "bottom"] as const)
      .filter((edge) => state.sidebars[edge] !== undefined)
      .map((edge): [ZoneKey, Zone] => [edge, state.sidebars[edge]!]),
  ]
}

function panelHolder(state: LayoutState, panelId: string) {
  for (const [key, zone] of zoneEntries(state)) {
    const panel = zone.panels.find((candidate) => candidate.id === panelId)
    if (panel) return { key, zone, panel }
  }
  return undefined
}

function tabHolder(state: LayoutState, tabId: string) {
  for (const [key, zone] of zoneEntries(state)) {
    for (const panel of zone.panels) {
      const tab = panel.tabs.find((candidate) => candidate.id === tabId)
      if (tab) return { key, zone, panel, tab }
    }
  }
  return undefined
}

/**
 * The tab to show for the file whose first tab has the id `id`. Of several, one
 * in the focused panel comes first, and then one that shows. The id of a further
 * tab gives that one.
 */
export function openTabOf(state: LayoutState, id: string): Tab | undefined {
  const exact = id === firstTabId(id) ? undefined : tabHolder(state, id)?.tab
  if (exact) return exact
  const panels = layoutPanels(state)
  const focused = panels.filter((panel) => panel.id === state.focusedPanelId)
  const has = (tab: Tab | undefined) =>
    tab !== undefined && firstTabId(tab.id) === firstTabId(id)
  return (
    focused.map(showingIn).find(has) ??
    focused.flatMap(({ tabs }) => tabs).find(has) ??
    panels.map(showingIn).find(has) ??
    panels.flatMap(({ tabs }) => tabs).find(has)
  )
}

/** Whether the zone with the tab `tabId` has room for one more panel. */
export function hasRoomBeside(state: LayoutState, tabId: string): boolean {
  const holder = tabHolder(state, tabId)
  return !!holder && holder.zone.panels.length < MAX_PANELS
}

/** Every panel in the window, main zone first and then edge order. */
export function layoutPanels(state: LayoutState): Panel[] {
  return zoneEntries(state).flatMap(([, zone]) => zone.panels)
}

/** The edge whose sidebar holds `tabId`, or undefined in the main zone. */
export function tabSidebarEdge(
  state: LayoutState,
  tabId: string,
): SidebarEdge | undefined {
  const key = tabHolder(state, tabId)?.key
  return key !== "main" ? key : undefined
}

function withZonePanels(
  state: LayoutState,
  key: ZoneKey,
  panels: Panel[],
): LayoutState {
  if (key === "main") return withMainPanels(state, panels)
  const sidebar = state.sidebars[key]
  if (!sidebar) return state
  return {
    ...state,
    sidebars: {
      ...state.sidebars,
      [key]: { ...sidebar, panels },
    },
  }
}

/** Puts `panel` on `side` of the panel `targetId`, wherever that one is. */
function splitPanel(
  state: LayoutState,
  targetId: string,
  panel: Panel,
  side: Side,
): LayoutState {
  const holder = panelHolder(state, targetId)
  if (!holder) return state
  const zone = splitZone(holder.zone, holder.key, targetId, panel, side)
  const next =
    holder.key === "main"
      ? { ...state, main: zone }
      : {
          ...state,
          sidebars: {
            ...state.sidebars,
            [holder.key]: { ...state.sidebars[holder.key], ...zone },
          },
        }
  return { ...next, focusedPanelId: panel.id }
}

/** Puts `panel` in the main zone, right of the focused panel. */
function splitMain(state: LayoutState, panel: Panel): LayoutState {
  const beside = focused(state.main.panels, state.focusedPanelId)
  return splitPanel(state, beside.id, panel, "right")
}

function replacePanel(state: LayoutState, replacement: Panel): LayoutState {
  const holder = panelHolder(state, replacement.id)
  if (!holder) return state
  return withZonePanels(
    state,
    holder.key,
    holder.zone.panels.map((panel) =>
      panel.id === replacement.id ? replacement : panel,
    ),
  )
}

function mapPanels(
  state: LayoutState,
  change: (panel: Panel) => Panel,
): LayoutState {
  return {
    ...state,
    main: { ...state.main, panels: state.main.panels.map(change) },
    sidebars: Object.fromEntries(
      Object.entries(state.sidebars).map(([edge, sidebar]) => [
        edge,
        sidebar && { ...sidebar, panels: sidebar.panels.map(change) },
      ]),
    ),
  }
}

/**
 * Drops empty panels and sidebars. The main zone keeps one panel, with a New tab
 * when it has no other.
 */
function pruneEmpty(state: LayoutState): LayoutState {
  const withTabs = state.main.panels.filter((panel) => panel.tabs.length > 0)
  const mainPanels = withTabs.length
    ? withTabs
    : [{ ...newPanelWith(newNewTab()), id: state.main.panels[0].id }]
  const sidebars = Object.fromEntries(
    Object.entries(state.sidebars).flatMap(([edge, sidebar]) => {
      if (!sidebar) return []
      const panels = sidebar.panels.filter((panel) => panel.tabs.length > 0)
      return panels.length ? [[edge, { ...sidebar, panels }]] : []
    }),
  ) as LayoutState["sidebars"]
  let focusedPanelId = state.focusedPanelId
  if (
    !panelHolder(
      { ...state, main: { panels: mainPanels }, sidebars },
      focusedPanelId,
    )
  ) {
    const oldIndex = state.main.panels.findIndex(
      (panel) => panel.id === focusedPanelId,
    )
    focusedPanelId =
      oldIndex >= 0
        ? mainPanels[Math.min(oldIndex, mainPanels.length - 1)].id
        : mainPanels[0].id
  }
  return {
    ...state,
    main: { ...state.main, panels: mainPanels },
    sidebars,
    focusedPanelId,
  }
}

/** The tabs whose note is at `path` or inside the folder `path`. */
function isAtOrUnder(file: { path: string }, path: string): boolean {
  return file.path === path || file.path.startsWith(`${path}/`)
}

/** Whether a permanent tool tab with this id exists in any zone. */
function holdsPermanentTool(state: LayoutState, tabId: string): boolean {
  const zones: Zone[] = [
    state.main,
    ...Object.values(state.sidebars).filter(
      (sidebar): sidebar is Sidebar => sidebar !== undefined,
    ),
  ]
  return zones.some((zone) =>
    zone.panels.some((panel) =>
      panel.tabs.some(
        (tab) =>
          tab.id === tabId &&
          tab.content.type === "tool" &&
          tab.content.permanent,
      ),
    ),
  )
}

/** Changes the tabs of the note at `path`. */
function mapNote(
  state: LayoutState,
  path: string,
  change: (content: NoteContent) => NoteContent,
): LayoutState {
  return mapPanels(state, (panel) => ({
    ...panel,
    tabs: panel.tabs.map((tab) =>
      tab.content.type === "note" && tab.content.note.path === path
        ? { ...tab, content: change(tab.content) }
        : tab,
    ),
  }))
}

function extensionOf(path: string): string {
  return path.slice(path.lastIndexOf(".") + 1).toLowerCase()
}

/** `content` with `text`, for its editor to take when it is another one. */
function withNoteText(content: NoteContent, text: string): NoteContent {
  if (content.note.text === text) return content
  return {
    ...content,
    note: { ...content.note, text },
    unsaved: undefined,
    revision: (content.revision ?? 0) + 1,
  }
}

/** A new `tab`, told apart from a renamed one whose view has its id. */
function withOwnView(state: LayoutState, tab: Tab): Tab {
  const views = new Set(
    layoutPanels(state).flatMap((panel) => panel.tabs.map(tabView)),
  )
  if (!views.has(tab.id)) return tab
  let count = 2
  while (views.has(`${tab.id}#${count}`)) count++
  return { ...tab, view: `${tab.id}#${count}` }
}

/** What names the view of `tab`, whatever its file is called by now. */
export function tabView(tab: Tab): string {
  return tab.view ?? tab.id
}

/** `tab`, for good. */
function kept(tab: Tab): Tab {
  return tab.temporary ? { ...tab, temporary: undefined } : tab
}

/** The tab that shows in `panel`. */
function showingIn(panel: Panel): Tab | undefined {
  return panel.tabs.find(({ id }) => id === panel.activeTabId)
}

/** Whether `open`, which shows, gives its place to `tab` as that opens. */
function givesWay(open: Tab | undefined, tab: Tab): boolean {
  if (!open || tab.content.type === "new-tab") return false
  return (
    open.content.type === "new-tab" ||
    open.id === SAMPLE_TAB_ID ||
    (open.temporary === true && tab.temporary === true)
  )
}

/** `panel` with `tab` opened in it: last, or in the place of what gives way. */
function withOpened(panel: Panel, tab: Tab): Panel {
  const showing = showingIn(panel)
  return {
    ...panel,
    tabs: givesWay(showing, tab)
      ? panel.tabs.map((open) => (open === showing ? tab : open))
      : [...panel.tabs, tab],
    activeTabId: tab.id,
  }
}

/**
 * `panel` with `tab`, from another panel, put at `toIndex` or last. A New tab
 * that shows there goes, unless it is another one that comes.
 */
function withMoved(panel: Panel, tab: Tab, toIndex?: number): Panel {
  const showing = showingIn(panel)
  const at = Math.max(0, toIndex ?? panel.tabs.length)
  const tabs = panel.tabs.toSpliced(at, 0, tab)
  const goes =
    showing?.content.type === "new-tab" && tab.content.type !== "new-tab"
  return {
    ...panel,
    tabs: goes ? tabs.filter((open) => open !== showing) : tabs,
    activeTabId: tab.id,
  }
}

/** `state` with an open sidebar on `edge`, which has a panel. */
function withSidebar(
  state: LayoutState,
  edge: SidebarEdge,
): { state: LayoutState; panel: Panel } {
  const sidebar = state.sidebars[edge]
  if (sidebar && sidebar.panels.length > 0 && !sidebar.collapsed)
    return { state, panel: sidebar.panels[0] }
  const panels = sidebar?.panels.length ? sidebar.panels : [newPanel()]
  const open: Sidebar = { ...sidebar, panels, collapsed: false }
  return {
    state: { ...state, sidebars: { ...state.sidebars, [edge]: open } },
    panel: panels[0],
  }
}

/** `at` as a place in a panel, in `state` with the sidebar it needs. */
function panelPlace(state: LayoutState, at: TabPlace) {
  if (at === "next") {
    const panel =
      panelHolder(state, state.focusedPanelId)?.panel ?? state.main.panels[0]
    const shown = panel.tabs.findIndex(({ id }) => id === panel.activeTabId)
    return { state, panelId: panel.id, index: shown + 1 }
  }
  if ("panelId" in at) return { state, ...at }
  const { state: next, panel } = withSidebar(state, at.edge)
  return { state: next, panelId: panel.id }
}

/** Puts `tab`, which is not open, at `at`. */
function openAt(before: LayoutState, tab: Tab, at: TabPlace): LayoutState {
  const { state, panelId, index, side } = panelPlace(before, at)
  const target = panelHolder(state, panelId)
  // Its panel is gone: the file still opens.
  if (!target) return openMainTab(before, tab)
  if (side && target.zone.panels.length < MAX_PANELS)
    return splitPanel(state, panelId, newPanelWith(tab), side)
  return {
    ...replacePanel(state, withMoved(target.panel, tab, index)),
    focusedPanelId: panelId,
  }
}

/** Shows the open tab `tabId` at `at`, for good. */
function placeTab(
  before: LayoutState,
  tabId: string,
  at: TabPlace,
): LayoutState {
  const { state, panelId, index, side } = panelPlace(before, at)
  const holder = tabHolder(state, tabId)
  if (!holder) return before
  const shown = replacePanel(state, {
    ...holder.panel,
    activeTabId: tabId,
    tabs: holder.panel.tabs.map((tab) => (tab.id === tabId ? kept(tab) : tab)),
  })
  const stays = holder.panel.id === panelId && index === undefined && !side
  if (stays || !panelHolder(state, panelId))
    return { ...shown, focusedPanelId: holder.panel.id }
  return layout(shown, {
    type: "moveTab",
    tabId,
    toPanelId: panelId,
    toIndex: index,
    beside: side !== undefined,
    side,
  })
}

/**
 * Shows a tab in the main zone: the open one of its file, wherever that is, or
 * else `tab`, in the focused panel, where it can take the place of the tab that
 * shows (`givesWay`). `beside` puts it in a fresh panel, and `at` in any place.
 */
function openMainTab(
  state: LayoutState,
  tab: Tab,
  beside = false,
  at?: TabPlace,
  openId = openTabOf(state, tab.id)?.id,
): LayoutState {
  const holder = openId === undefined ? undefined : tabHolder(state, openId)
  if (holder) {
    const { id } = holder.tab
    // An open editor takes the text only when it is not the one it has.
    const showing = (open: Tab): Tab => ({
      ...open,
      temporary: open.temporary && tab.temporary,
      content:
        open.content.type === "note" && tab.content.type === "note"
          ? withNoteText(open.content, tab.content.note.text)
          : open.content.type === "plugin-file" &&
              tab.content.type === "plugin-file"
            ? // Not a reason to read the file again.
              { ...tab.content, revision: open.content.revision }
            : tab.content,
    })
    const shown = replacePanel(state, {
      ...holder.panel,
      activeTabId: id,
      tabs: holder.panel.tabs.map((open) =>
        open.id === id ? showing(open) : open,
      ),
    })
    if (at) return placeTab(shown, id, at)
    return beside
      ? showBeside(shown, id)
      : { ...shown, focusedPanelId: holder.panel.id }
  }
  tab = withOwnView(state, tab)
  if (at) return openAt(state, tab, at)
  // Beside: a fresh panel takes the tab, so the focused panel keeps its
  // tabs — the sample among them. At the cap the tab opens in the focused
  // panel instead, as a plain open would.
  if (beside && canAddPanel(state)) {
    return splitMain(state, newPanelWith(tab))
  }
  const target = focused(state.main.panels, state.focusedPanelId)
  // The focus may be in a sidebar: what was opened is what comes next.
  return {
    ...replacePanel(state, withOpened(target, tab)),
    focusedPanelId: target.id,
  }
}

/**
 * Moves an open tab to a fresh panel, right of the focused one, which gets a New
 * tab when the tab was all it had.
 */
function showBeside(state: LayoutState, tabId: string): LayoutState {
  const target = focused(state.main.panels, state.focusedPanelId)
  const alone = target.tabs.length === 1 && target.tabs[0].id === tabId
  return layout(
    alone && canAddPanel(state)
      ? replacePanel(state, { ...target, tabs: [...target.tabs, newNewTab()] })
      : state,
    { type: "moveTab", tabId, toPanelId: target.id, beside: true },
  )
}

/** Another tab with what `tab` has, or undefined when there can only be one. */
function secondOf(
  state: LayoutState,
  tab: Tab,
  terminalId?: string,
): Tab | undefined {
  const { id, content } = tab
  switch (content.type) {
    case "note":
    case "plugin-file":
      return id === SAMPLE_TAB_ID
        ? undefined
        : withOwnView(state, { id: copyIdFor(state, id), content })
    case "terminal":
      return newTerminalTab(content.cwd, terminalId)
    case "web-page":
      return newWebPageTab(content.url)
    case "new-tab":
      return newNewTab()
    case "tool":
      return content.permanent
        ? undefined
        : newExtraToolTab(content.toolId, content)
  }
}

/** Opens an extra tool in the focused panel, wherever that panel lives. */
function openExtraTool(
  state: LayoutState,
  toolId: ExtraToolId,
  root?: string,
  at?: TabPlace,
): LayoutState {
  const tab = newExtraToolTab(
    toolId,
    root ? { type: "tool", toolId, permanent: false, root } : undefined,
  )
  if (at) return openAt(state, tab, at)
  const target = panelHolder(state, state.focusedPanelId)
  if (!target) return state
  return {
    ...replacePanel(state, withOpened(target.panel, tab)),
    focusedPanelId: target.panel.id,
  }
}

/**
 * Applies one action to the layout state and returns the new state.
 * Opening a file that is already open focuses its tab wherever it is;
 * otherwise it opens in the focused panel, in a temporary tab. That takes the
 * place of the tab showing there when it is temporary too, a New tab or the
 * sample tab.
 */
export function layout(state: LayoutState, action: LayoutAction): LayoutState {
  switch (action.type) {
    case "openNote":
      return openMainTab(
        state,
        {
          id: action.note.path,
          content: { type: "note", note: action.note },
          temporary: action.keep ? undefined : true,
        },
        action.beside,
        action.at,
        action.tabId,
      )
    case "openPluginFile":
      return openMainTab(
        state,
        {
          id: action.file.outside
            ? selectedFileTabId(action.file.path)
            : pluginFileTabId(action.file.path, action.source),
          content: {
            type: "plugin-file",
            pluginId: action.pluginId,
            documentType: action.documentType,
            file: action.file,
            ...(action.source ? { source: true } : {}),
          },
          temporary: action.keep ? undefined : true,
        },
        action.beside,
        action.at,
      )
    case "showBeside":
      return showBeside(state, action.tabId)
    case "splitTab": {
      const holder = tabHolder(state, action.tabId)
      if (!holder || !hasRoomBeside(state, action.tabId)) return state
      const second = secondOf(state, holder.tab, action.terminalId)
      if (!second) return state
      const { panel } = holder
      return splitPanel(state, panel.id, newPanelWith(second), action.side)
    }
    case "placeTab":
      return placeTab(state, action.tabId, action.at)
    case "keepTab": {
      const holder = tabHolder(state, action.tabId)
      if (!holder?.tab.temporary) return state
      return replacePanel(state, {
        ...holder.panel,
        tabs: holder.panel.tabs.map((tab) =>
          tab === holder.tab ? kept(tab) : tab,
        ),
      })
    }
    case "openTerminal":
      return openMainTab(
        state,
        newTerminalTab(action.cwd, action.tabId),
        action.beside,
        action.at,
      )
    case "openNewTab":
      return openMainTab(
        action.panelId ? { ...state, focusedPanelId: action.panelId } : state,
        newNewTab(),
      )
    case "closeTerminals":
      return pruneEmpty(
        mapPanels(state, (panel) => {
          const tabs = panel.tabs.filter(
            (tab) => tab.content.type !== "terminal",
          )
          if (tabs.length === panel.tabs.length) return panel
          const activeTabId = tabs.some((tab) => tab.id === panel.activeTabId)
            ? panel.activeTabId
            : tabs[0]?.id
          return { ...panel, tabs, activeTabId }
        }),
      )
    case "openWebPage":
      return openMainTab(state, newWebPageTab(action.url), false, action.at)
    case "webPageChanged":
      return mapPanels(state, (panel) => {
        if (!panel.tabs.some((tab) => tab.id === action.tabId)) return panel
        return {
          ...panel,
          tabs: panel.tabs.map((tab) =>
            tab.id === action.tabId && tab.content.type === "web-page"
              ? {
                  ...tab,
                  content: {
                    ...tab.content,
                    ...(action.url !== undefined ? { url: action.url } : {}),
                    ...(action.title !== undefined
                      ? { title: action.title }
                      : {}),
                  },
                }
              : tab,
          ),
        }
      })
    case "closeWebPages":
      return pruneEmpty(
        mapPanels(state, (panel) => {
          const tabs = panel.tabs.filter(
            (tab) => tab.content.type !== "web-page",
          )
          if (tabs.length === panel.tabs.length) return panel
          const activeTabId = tabs.some((tab) => tab.id === panel.activeTabId)
            ? panel.activeTabId
            : tabs[0]?.id
          return { ...panel, tabs, activeTabId }
        }),
      )
    case "activateTab": {
      const holder = panelHolder(state, action.panelId)
      if (!holder?.panel.tabs.some((tab) => tab.id === action.tabId)) {
        return state
      }
      const activeTab = holder.panel.tabs.find(
        (tab) => tab.id === action.tabId,
      )!
      return {
        ...replacePanel(state, {
          ...holder.panel,
          activeTabId: action.tabId,
        }),
        // Tool interactions must not steal the content panel's focus: opening
        // a tree item or search result still targets the last content panel.
        focusedPanelId:
          activeTab.content.type === "tool"
            ? state.focusedPanelId
            : action.panelId,
      }
    }
    case "focusPanel": {
      const holder = panelHolder(state, action.panelId)
      if (!holder) return state
      const active = holder.panel.tabs.find(
        (tab) => tab.id === holder.panel.activeTabId,
      )
      if (active?.content.type === "tool") return state
      return { ...state, focusedPanelId: action.panelId }
    }
    case "closeTab": {
      if (
        action.pluginOff === undefined &&
        holdsPermanentTool(state, action.tabId)
      )
        return state
      if (
        onlyNewTab(state.main.panels) &&
        state.main.panels[0].tabs[0].id === action.tabId
      )
        return state
      return pruneEmpty(
        mapPanels(state, (panel) => {
          const index = panel.tabs.findIndex((tab) => tab.id === action.tabId)
          if (index === -1) return panel
          const tabs = panel.tabs.filter((tab) => tab.id !== action.tabId)
          const activeTabId =
            panel.activeTabId === action.tabId
              ? tabs[Math.min(index, tabs.length - 1)]?.id
              : panel.activeTabId
          return { ...panel, tabs, activeTabId }
        }),
      )
    }
    case "closePath": {
      return pruneEmpty(
        mapPanels(state, (panel) => {
          const tabs = panel.tabs.filter((tab) => {
            if (tab.content.type === "note")
              return !isAtOrUnder(tab.content.note, action.path)
            if (tab.content.type === "plugin-file")
              return !isAtOrUnder(tab.content.file, action.path)
            return true
          })
          if (tabs.length === panel.tabs.length) return panel
          const activeTabId = tabs.some((tab) => tab.id === panel.activeTabId)
            ? panel.activeTabId
            : tabs[0]?.id
          return { ...panel, tabs, activeTabId }
        }),
      )
    }
    case "renamePath": {
      // A rename moves the tabs at and below the old path: the note's own
      // tab, tabs inside a renamed folder (keeping their names), and the
      // folder's own note tab. The active tab follows its rename.
      return mapPanels(state, (panel) => {
        const tabs = panel.tabs.map((tab): Tab => {
          const { content } = tab
          if (content.type === "tool" && content.root) {
            const root = mapRenamedPath(content.root, action.from, action.to)
            return root
              ? { ...tab, content: { ...content, root: root.path } }
              : tab
          }
          if (content.type === "terminal" && content.cwd) {
            const cwd = mapRenamedPath(content.cwd, action.from, action.to)
            return cwd
              ? { ...tab, content: { ...content, cwd: cwd.path } }
              : tab
          }
          if (tab.content.type === "plugin-file") {
            // A file outside the vault has a handle for its path.
            if (tab.content.file.outside) return tab
            const renamed = mapRenamedPath(
              tab.content.file.path,
              action.from,
              action.to,
            )
            if (!renamed) return tab
            return {
              ...tab,
              id: renamedTabId(tab.id, action.from, action.to),
              // A page made for one type of file cannot go on with another.
              view:
                extensionOf(renamed.path) === extensionOf(tab.content.file.path)
                  ? tabView(tab)
                  : undefined,
              content: {
                ...tab.content,
                file: {
                  path: renamed.path,
                  name: renamed.path.slice(renamed.path.lastIndexOf("/") + 1),
                },
              },
            }
          }
          if (tab.content.type !== "note") return tab
          const { note } = tab.content
          const renamed = mapRenamedPath(note.path, action.from, action.to)
          if (!renamed || tab.id === SAMPLE_TAB_ID) return tab
          return {
            ...tab,
            id: renamedTabId(tab.id, action.from, action.to),
            content: {
              ...tab.content,
              note: {
                ...tab.content.note,
                path: renamed.path,
                name: renamed.descendant
                  ? tab.content.note.name
                  : noteNameOf(renamed.path),
              },
            },
          }
        })
        // The active tab follows its rename, through its tab's new id.
        const activeIndex = panel.tabs.findIndex(
          (tab) => tab.id === panel.activeTabId,
        )
        const activeTabId =
          activeIndex === -1 ? panel.activeTabId : tabs[activeIndex].id
        return { ...panel, tabs, activeTabId }
      })
    }
    case "noteTextSaved": {
      // The editor has the text already; what opens the note next needs it.
      return mapNote(state, action.path, (content) => ({
        ...content,
        note: { ...content.note, text: action.text },
        unsaved: undefined,
      }))
    }
    case "noteTextLeft": {
      const { text, error } = action
      return mapNote(state, action.path, (content) => ({
        ...content,
        unsaved: { text, error },
      }))
    }
    case "noteRewritten": {
      // Rocky changed the note's links, or another tab, window or program saved
      // edits in it; an open editor was told itself.
      return mapNote(state, action.path, (content) => ({
        ...content,
        note: { ...content.note, text: action.text },
        unsaved: content.unsaved && {
          ...content.unsaved,
          text: mergedText(
            content.note.text,
            content.unsaved.text,
            action.text,
            action.of,
          ),
        },
      }))
    }
    case "noteSaveLanded": {
      return mapNote(state, action.path, (content) => ({
        ...content,
        note: { ...content.note, text: action.text },
        unsaved:
          content.unsaved?.text === action.text ? undefined : content.unsaved,
      }))
    }
    case "reloadPluginFile": {
      // A file that changed outside its tab (the watcher's sweep, or another
      // tab's save): every plugin view of it reads it again, focus unmoved.
      let reloaded = false
      const next = mapPanels(state, (panel) => ({
        ...panel,
        tabs: panel.tabs.map((tab) => {
          if (
            tab.content.type !== "plugin-file" ||
            tab.content.file.outside ||
            tab.content.file.path !== action.path
          ) {
            return tab
          }
          reloaded = true
          return {
            ...tab,
            content: {
              ...tab.content,
              revision: (tab.content.revision ?? 0) + 1,
            },
          }
        }),
      }))
      return reloaded ? next : state
    }
    case "closePluginTabs": {
      return pruneEmpty(
        mapPanels(state, (panel) => {
          const tabs = panel.tabs.filter(
            (tab) =>
              action.except?.includes(tab.id) ||
              (tab.content.type === "tool"
                ? !action.tools?.includes(tab.content.toolId)
                : tab.content.type !== "plugin-file" ||
                  tab.content.pluginId !== action.pluginId),
          )
          if (tabs.length === panel.tabs.length) return panel
          const activeTabId = tabs.some((tab) => tab.id === panel.activeTabId)
            ? panel.activeTabId
            : tabs[0]?.id
          return { ...panel, tabs, activeTabId }
        }),
      )
    }
    case "closeAllTabs": {
      const panel = newPanelWith(newNewTab())
      return {
        ...withMainPanels(state, [panel]),
        focusedPanelId: panel.id,
      }
    }
    case "splitPanel": {
      if (!canAddPanel(state)) return state
      return splitMain(state, newPanelWith(newNewTab()))
    }
    case "reorderTab": {
      const holder = panelHolder(state, action.panelId)
      if (!holder) return state
      const from = holder.panel.tabs.findIndex((tab) => tab.id === action.tabId)
      if (from === -1) return state
      const tabs = [...holder.panel.tabs]
      const [tab] = tabs.splice(from, 1)
      const to = Math.max(0, Math.min(action.toIndex, tabs.length))
      tabs.splice(to, 0, tab)
      return replacePanel(state, { ...holder.panel, tabs })
    }
    case "moveTab": {
      const from = tabHolder(state, action.tabId)
      const to = panelHolder(state, action.toPanelId)
      if (!from || !to) return state
      if (
        to.key === "main" &&
        from.tab.content.type === "tool" &&
        from.tab.content.permanent
      ) {
        const toolId = from.tab.content.toolId
        if (!action.extraTools?.includes(toolId)) return state
        const tab = newExtraToolTab(toolId, from.tab.content)
        if (action.beside && to.zone.panels.length < MAX_PANELS) {
          return splitPanel(
            state,
            action.toPanelId,
            newPanelWith(tab),
            action.side ?? "right",
          )
        }
        return {
          ...replacePanel(state, withMoved(to.panel, tab, action.toIndex)),
          focusedPanelId: to.panel.id,
        }
      }

      const moved = from.panel.id === to.panel.id ? from.tab : kept(from.tab)
      const fromIndex = from.panel.tabs.findIndex(
        (tab) => tab.id === action.tabId,
      )
      const rest = from.panel.tabs.filter((tab) => tab.id !== action.tabId)
      const leaving: Panel = {
        ...from.panel,
        tabs: rest,
        activeTabId:
          from.panel.activeTabId === action.tabId
            ? rest[Math.min(fromIndex, rest.length - 1)]?.id
            : from.panel.activeTabId,
      }
      let next = replacePanel(state, leaving)
      const target = panelHolder(next, action.toPanelId)
      if (!target) return state

      // A side drop tiles a fresh panel beside the target in any zone. At
      // the panel cap it falls back to joining the target's tab strip; a
      // panel this move empties does not count.
      const emptied =
        rest.length === 0 &&
        from.key === target.key &&
        from.panel.id !== target.panel.id
      if (
        action.beside &&
        target.zone.panels.length - (emptied ? 1 : 0) < MAX_PANELS
      ) {
        // Out of its panel, even when beside it.
        const fresh = newPanelWith(kept(from.tab))
        return pruneEmpty(
          splitPanel(next, action.toPanelId, fresh, action.side ?? "right"),
        )
      }

      // Into a strip: the target takes the tab at `toIndex`, its place in
      // the strip before the move. Within one panel, removing the tab
      // shifts the tabs after it one place left.
      if (from.panel.id === target.panel.id) {
        const wanted = action.toIndex ?? rest.length
        const at = Math.max(0, fromIndex < wanted ? wanted - 1 : wanted)
        next = replacePanel(next, {
          ...target.panel,
          tabs: rest.toSpliced(at, 0, moved),
          activeTabId: moved.id,
        })
      } else {
        next = replacePanel(
          next,
          withMoved(target.panel, moved, action.toIndex),
        )
      }
      return pruneEmpty({ ...next, focusedPanelId: target.panel.id })
    }
    case "moveTabToEdge": {
      const holder = tabHolder(state, action.tabId)
      if (!holder) return state
      const { state: next, panel } = withSidebar(state, action.edge)
      return layout(next, {
        type: "moveTab",
        tabId: action.tabId,
        toPanelId: panel.id,
      })
    }
    case "setSidebarCollapsed": {
      const edge = action.edge ?? "left"
      const sidebar = state.sidebars[edge]
      if (!sidebar) return state
      return {
        ...state,
        sidebars: {
          ...state.sidebars,
          [edge]: { ...sidebar, collapsed: action.collapsed },
        },
      }
    }
    case "resizeSidebars": {
      const sidebars = { ...state.sidebars }
      for (const edge of SIDEBAR_EDGES) {
        const sidebar = sidebars[edge]
        if (sidebar && edge in action.sizes) {
          sidebars[edge] = { ...sidebar, size: action.sizes[edge] }
        }
      }
      return { ...state, sidebars }
    }
    case "resizeTiles": {
      const { zone: key } = action
      if (key === "main") {
        return { ...state, main: resizeZone(state.main, action) }
      }
      const sidebar = state.sidebars[key]
      if (!sidebar) return state
      return {
        ...state,
        sidebars: { ...state.sidebars, [key]: resizeZone(sidebar, action) },
      }
    }
    case "activateSidebarTool": {
      const tabId = toolTabId(action.toolId)
      const holder = tabHolder(state, tabId)
      if (!holder) return state
      return replacePanel(state, { ...holder.panel, activeTabId: tabId })
    }
    case "syncTools":
      return syncTools(state, action.tools, action.except)
    case "openExtraTool":
      return openExtraTool(state, action.toolId, action.root, action.at)
    case "setToolQuery":
      return mapPanels(state, (panel) => ({
        ...panel,
        tabs: panel.tabs.map((tab) =>
          tab.id === action.tabId && tab.content.type === "tool"
            ? {
                ...tab,
                content: { ...tab.content, query: action.query },
              }
            : tab,
        ),
      }))
    case "setToolRoot":
      return mapPanels(state, (panel) => ({
        ...panel,
        tabs: panel.tabs.map((tab) =>
          tab.id === action.tabId && tab.content.type === "tool"
            ? {
                ...tab,
                content: { ...tab.content, root: action.root },
              }
            : tab,
        ),
      }))
  }
}

/**
 * Gives every tool its permanent instance on its default edge (a tool that
 * already has one keeps it where it is) and removes every instance of a tool
 * not in `tools`, with the sidebars and panels that leaves empty. The tabs in
 * `except` stay.
 */
function syncTools(
  state: LayoutState,
  tools: readonly ToolDefault[],
  except: readonly string[] = [],
): LayoutState {
  const known = new Set(tools.map((tool) => tool.id))
  let next = state
  const stays = ({ id, content }: Tab) =>
    content.type !== "tool" || known.has(content.toolId) || except.includes(id)
  const stale = layoutPanels(state).some((panel) => !panel.tabs.every(stays))
  if (stale) {
    next = pruneEmpty(
      mapPanels(state, (panel) => {
        const tabs = panel.tabs.filter(stays)
        if (tabs.length === panel.tabs.length) return panel
        const activeTabId = tabs.some((tab) => tab.id === panel.activeTabId)
          ? panel.activeTabId
          : tabs[0]?.id
        return { ...panel, tabs, activeTabId }
      }),
    )
  }
  for (const tool of tools) {
    const id = toolTabId(tool.id)
    if (holdsPermanentTool(next, id)) continue
    const sidebar = next.sidebars[tool.defaultEdge]
    const tab = permanentToolTab(tool.id)
    if (sidebar) {
      const [first, ...rest] = sidebar.panels
      next = {
        ...next,
        sidebars: {
          ...next.sidebars,
          [tool.defaultEdge]: {
            ...sidebar,
            panels: [
              {
                ...first,
                tabs: [...first.tabs, tab],
                activeTabId: first.activeTabId ?? tab.id,
              },
              ...rest,
            ],
          },
        },
      }
    } else {
      const panel = newPanel()
      panel.tabs = [tab]
      panel.activeTabId = tab.id
      next = {
        ...next,
        sidebars: {
          ...next.sidebars,
          [tool.defaultEdge]: { panels: [panel], collapsed: false },
        },
      }
    }
  }
  return next
}

/** The window edges in the order sidebars are laid out and restored. */
export const SIDEBAR_EDGES = ["left", "right", "top", "bottom"] as const

/** A tool's permanent instance, as a tab. */
export function permanentToolTab(toolId: ToolId): Tab {
  return {
    id: toolTabId(toolId),
    content: { type: "tool", toolId, permanent: true },
  }
}

/** The tab of the sample note. */
function sampleTab(): Tab {
  return {
    id: SAMPLE_TAB_ID,
    content: { type: "note", note: { path: "", name: "", text: "" } },
  }
}

/**
 * The layout the app starts with: one main panel on the sample note, or `first`
 * for a vault, and, on each edge a tool declares as its default, one expanded sidebar panel
 * holding those tools' permanent instances (ADR-0028).
 */
export function initialLayout(
  tools: readonly ToolDefault[],
  first: Tab = sampleTab(),
): LayoutState {
  const panel = newPanelWith(first)
  const sidebars: LayoutState["sidebars"] = {}
  for (const edge of SIDEBAR_EDGES) {
    const onEdge = tools.filter((tool) => tool.defaultEdge === edge)
    if (onEdge.length === 0) continue
    const tabs = newPanel()
    tabs.tabs = onEdge.map((tool) => permanentToolTab(tool.id))
    tabs.activeTabId = tabs.tabs[0].id
    sidebars[edge] = { panels: [tabs], collapsed: false }
  }
  return {
    main: { panels: [panel] },
    sidebars,
    focusedPanelId: panel.id,
  }
}
