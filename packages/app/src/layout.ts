import {
  FolderTreeIcon,
  HeadingIcon,
  Link2Icon,
  SearchIcon,
} from "lucide-react"

import type { OpenedNote } from "./vault-sidebar.tsx"

/**
 * The layout state (ADR-0028): the main zone's panels and tabs, plus the
 * left sidebar. Pure state — the UI renders from it and dispatches actions
 * through `layout`. Open tabs are not persisted (that is #76).
 */

/** The tab showing the sample note, replaced by the first note opened. */
export const SAMPLE_TAB_ID = "sample"

/** The title of the sample tab the layout starts with. */
export const SAMPLE_TAB_TITLE = "Welcome to Rocky"

/** The most panels the main zone may show side by side. */
const MAX_PANELS = 4

/** A tool whose panel lives in the left sidebar. Tools are fixed: one
 * instance each, permanent, not closable or movable. Later tools plug in by
 * adding an entry here. The file tree is the first. */
export const SIDEBAR_TOOLS = [
  { id: "files", label: "Files", icon: FolderTreeIcon },
  { id: "search", label: "Search", icon: SearchIcon },
  { id: "backlinks", label: "Backlinks", icon: Link2Icon },
  { id: "toc", label: "Contents", icon: HeadingIcon },
] as const

/** The id of one of the sidebar's fixed tools. */
export type SidebarToolId = (typeof SIDEBAR_TOOLS)[number]["id"]

/** One open note: a tab in a main zone panel. */
export interface Tab {
  /** Stable identity for the tab; the note's vault-relative path. */
  id: string
  note: OpenedNote
}

/** One panel of the main zone: a stack of tabs, one showing. */
export interface Panel {
  id: string
  tabs: Tab[]
  /** The tab showing; undefined when the panel is empty. */
  activeTabId?: string
}

/** The whole window's layout state. */
export interface LayoutState {
  /** The main zone's panels, left to right; always at least one. */
  panels: Panel[]
  /** The panel new tabs open in and that keyboard input targets. */
  focusedPanelId: string
  /** Whether the left sidebar is collapsed to its edge handle. */
  sidebarCollapsed: boolean
  /** The tool showing in the left sidebar. */
  sidebarToolId: SidebarToolId
}

/** What the UI can ask the layout to do. */
export type LayoutAction =
  | {
      type: "openNote"
      note: OpenedNote
      /**
       * True for a Ctrl+click on a link chip (#66): the note opens in a
       * fresh panel beside the focused one. When it is already open
       * anywhere, that panel is focused instead, as with a plain open.
       */
      beside?: boolean
    }
  | { type: "activateTab"; panelId: string; tabId: string }
  | { type: "focusPanel"; panelId: string }
  | { type: "closeTab"; tabId: string }
  | { type: "closePath"; path: string }
  | { type: "renamePath"; from: string; to: string }
  | { type: "updateNoteText"; path: string; text: string }
  | { type: "closeAllTabs" }
  | { type: "splitPanel" }
  | { type: "reorderTab"; panelId: string; tabId: string; toIndex: number }
  | { type: "setSidebarCollapsed"; collapsed: boolean }
  | { type: "activateSidebarTool"; toolId: SidebarToolId }

let nextPanelId = 1

function newPanel(): Panel {
  return { id: `panel-${nextPanelId++}`, tabs: [] }
}

function focused(panels: Panel[], focusedPanelId: string): Panel {
  return panels.find((panel) => panel.id === focusedPanelId) ?? panels[0]
}

/** The tabs whose note is at `path` or inside the folder `path`. */
function isAtOrUnder(note: OpenedNote, path: string): boolean {
  return note.path === path || note.path.startsWith(`${path}/`)
}

/** The name of a note's file: its path without the folder or extension. */
export function noteNameOf(path: string): string {
  const withoutExtension = path.replace(/\.[^.]*$/, "")
  return withoutExtension.slice(withoutExtension.lastIndexOf("/") + 1)
}

/** The note that represents a folder: the file inside it named after it. */
export function folderNote(folder: string): string {
  return `${folder}/${noteNameOf(folder)}.typ`
}

/**
 * The tab id after `from` becomes `to`, or null when the tab is untouched:
 * the tab at the path, the folder's own note tab, or tabs nested inside a
 * renamed folder (which keep their own names).
 */
function renameTab(
  id: string,
  from: string,
  to: string,
): { id: string; keepsName: boolean } | null {
  if (id === from) return { id: to, keepsName: false }
  if (id === folderNote(from)) return { id: folderNote(to), keepsName: false }
  if (id.startsWith(`${from}/`)) {
    return { id: `${to}/${id.slice(from.length + 1)}`, keepsName: true }
  }
  return null
}

/**
 * After tabs close, panels that lost their last tab go away — unless every
 * panel is now empty, in which case one stays as the empty panel the
 * shortcuts show in. Focus follows the removed panel's place when it is gone.
 */
function afterClose(state: LayoutState, panels: Panel[]): LayoutState {
  const withTabs = panels.filter((panel) => panel.tabs.length > 0)
  const kept = withTabs.length > 0 ? withTabs : [panels[0] ?? newPanel()]
  const focusedIndex = Math.min(
    panels.findIndex((panel) => panel.id === state.focusedPanelId),
    kept.length - 1,
  )
  return { ...state, panels: kept, focusedPanelId: kept[focusedIndex].id }
}

/**
 * Applies one action to the layout state and returns the new state.
 * Opening a note that is already open focuses its tab wherever it is;
 * otherwise the tab opens in the focused panel, replacing the sample tab
 * when that is all the panel holds. Opening beside (a Ctrl+click on a link
 * chip, #66) opens the note in a fresh panel next to the focused one,
 * unless the note is already open or the panel cap is reached.
 */
export function layout(state: LayoutState, action: LayoutAction): LayoutState {
  switch (action.type) {
    case "openNote": {
      const holder = state.panels.find((panel) =>
        panel.tabs.some((tab) => tab.id === action.note.path),
      )
      if (holder) {
        return {
          ...state,
          focusedPanelId: holder.id,
          panels: state.panels.map((panel) =>
            panel.id === holder.id
              ? {
                  ...panel,
                  activeTabId: action.note.path,
                  tabs: panel.tabs.map((tab) =>
                    tab.id === action.note.path
                      ? { ...tab, note: action.note }
                      : tab,
                  ),
                }
              : panel,
          ),
        }
      }
      const tab: Tab = { id: action.note.path, note: action.note }
      // Beside: a fresh panel takes the tab, so the focused panel keeps its
      // tabs — the sample among them. At the cap the note opens in the
      // focused panel instead, as a plain open would.
      if (action.beside && state.panels.length < MAX_PANELS) {
        const index = state.panels.findIndex(
          (panel) => panel.id === state.focusedPanelId,
        )
        const panel = newPanel()
        panel.tabs = [tab]
        panel.activeTabId = tab.id
        const panels = [...state.panels]
        panels.splice(index + 1, 0, panel)
        return { ...state, panels, focusedPanelId: panel.id }
      }
      const target = focused(state.panels, state.focusedPanelId)
      const tabs =
        target.tabs.length === 1 && target.tabs[0].id === SAMPLE_TAB_ID
          ? [tab]
          : [...target.tabs, tab]
      return {
        ...state,
        panels: state.panels.map((panel) =>
          panel.id === target.id
            ? { ...panel, tabs, activeTabId: tab.id }
            : panel,
        ),
      }
    }
    case "activateTab": {
      if (!state.panels.some((panel) => panel.id === action.panelId)) {
        return state
      }
      return {
        ...state,
        focusedPanelId: action.panelId,
        panels: state.panels.map((panel) =>
          panel.id === action.panelId
            ? { ...panel, activeTabId: action.tabId }
            : panel,
        ),
      }
    }
    case "focusPanel": {
      if (!state.panels.some((panel) => panel.id === action.panelId)) {
        return state
      }
      return { ...state, focusedPanelId: action.panelId }
    }
    case "closeTab": {
      const panels = state.panels.map((panel) => {
        const index = panel.tabs.findIndex((tab) => tab.id === action.tabId)
        if (index === -1) return panel
        const tabs = panel.tabs.filter((tab) => tab.id !== action.tabId)
        const activeTabId =
          panel.activeTabId === action.tabId
            ? tabs[Math.min(index, tabs.length - 1)]?.id
            : panel.activeTabId
        return { ...panel, tabs, activeTabId }
      })
      return afterClose(state, panels)
    }
    case "closePath": {
      const panels = state.panels.map((panel) => {
        const tabs = panel.tabs.filter(
          (tab) => !isAtOrUnder(tab.note, action.path),
        )
        if (tabs.length === panel.tabs.length) return panel
        const activeTabId = tabs.some((tab) => tab.id === panel.activeTabId)
          ? panel.activeTabId
          : tabs[0]?.id
        return { ...panel, tabs, activeTabId }
      })
      return afterClose(state, panels)
    }
    case "renamePath": {
      // A rename moves the tabs at and below the old path: the note's own
      // tab, tabs inside a renamed folder (keeping their names), and the
      // folder's own note tab. The active tab follows its rename.
      return {
        ...state,
        panels: state.panels.map((panel) => {
          const tabs = panel.tabs.map((tab) => {
            const renamed = renameTab(tab.id, action.from, action.to)
            if (!renamed) return tab
            return {
              id: renamed.id,
              note: renamed.keepsName
                ? tab.note
                : {
                    ...tab.note,
                    path: renamed.id,
                    name: noteNameOf(renamed.id),
                  },
            }
          })
          const activeTabId = panel.activeTabId
            ? (renameTab(panel.activeTabId, action.from, action.to)?.id ??
              panel.activeTabId)
            : panel.activeTabId
          return { ...panel, tabs, activeTabId }
        }),
      }
    }
    case "updateNoteText": {
      // The text of a note that changed outside Rocky (issue #60): every
      // tab showing it takes the new text in place, without moving focus.
      return {
        ...state,
        panels: state.panels.map((panel) => ({
          ...panel,
          tabs: panel.tabs.map((tab) =>
            tab.id === action.path
              ? { ...tab, note: { ...tab.note, text: action.text } }
              : tab,
          ),
        })),
      }
    }
    case "closeAllTabs": {
      const panel = newPanel()
      return { ...state, panels: [panel], focusedPanelId: panel.id }
    }
    case "splitPanel": {
      if (state.panels.length >= MAX_PANELS) return state
      const index = state.panels.findIndex(
        (panel) => panel.id === state.focusedPanelId,
      )
      const panel = newPanel()
      const panels = [...state.panels]
      panels.splice(index + 1, 0, panel)
      return { ...state, panels, focusedPanelId: panel.id }
    }
    case "reorderTab": {
      return {
        ...state,
        panels: state.panels.map((panel) => {
          if (panel.id !== action.panelId) return panel
          const from = panel.tabs.findIndex((tab) => tab.id === action.tabId)
          if (from === -1) return panel
          const tabs = [...panel.tabs]
          const [tab] = tabs.splice(from, 1)
          const to = Math.max(0, Math.min(action.toIndex, tabs.length))
          tabs.splice(to, 0, tab)
          return { ...panel, tabs }
        }),
      }
    }
    case "setSidebarCollapsed":
      return { ...state, sidebarCollapsed: action.collapsed }
    case "activateSidebarTool": {
      if (!SIDEBAR_TOOLS.some((tool) => tool.id === action.toolId)) {
        return state
      }
      return { ...state, sidebarToolId: action.toolId }
    }
  }
}

/** The layout the app starts with: one panel on the sample note, sidebar open. */
export function initialLayout(): LayoutState {
  const panel: Panel = {
    id: `panel-${nextPanelId++}`,
    tabs: [{ id: SAMPLE_TAB_ID, note: { path: "", name: "", text: "" } }],
    activeTabId: SAMPLE_TAB_ID,
  }
  return {
    panels: [panel],
    focusedPanelId: panel.id,
    sidebarCollapsed: false,
    sidebarToolId: "files",
  }
}
