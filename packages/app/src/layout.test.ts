import type { OpenedNote } from "./vault-sidebar.tsx"
import { describe, expect, it } from "vitest"

import {
  initialLayout,
  layout,
  SAMPLE_TAB_ID,
  type LayoutState,
} from "./layout.ts"

function note(path: string, text = ""): OpenedNote {
  return {
    path,
    name: (path.split("/").pop() ?? path).replace(/\.typ$/, ""),
    text,
  }
}

/** Opens `opened` in the layout's focused panel. */
function open(state: LayoutState, opened: OpenedNote): LayoutState {
  return layout(state, { type: "openNote", note: opened })
}

function tabs(state: LayoutState): string[] {
  return state.panels[0].tabs.map((tab) => tab.id)
}

function activeTab(state: LayoutState): string | undefined {
  return state.panels[0].activeTabId
}

describe("layout state", () => {
  it("starts with one panel showing the sample note and the sidebar open", () => {
    const state = initialLayout()

    expect(state.panels).toHaveLength(1)
    expect(tabs(state)).toEqual([SAMPLE_TAB_ID])
    expect(activeTab(state)).toBe(SAMPLE_TAB_ID)
    expect(state.sidebarCollapsed).toBe(false)
    expect(state.focusedPanelId).toBe(state.panels[0].id)
  })

  it("opening a note opens a tab in the focused panel, replacing the sample", () => {
    const state = open(initialLayout(), note("Ideas.typ"))

    expect(tabs(state)).toEqual(["Ideas.typ"])
    expect(activeTab(state)).toBe("Ideas.typ")
  })

  it("opening a note already open focuses its tab and keeps its text current", () => {
    let state = open(initialLayout(), note("Ideas.typ", "old"))
    state = open(state, note("Plan.typ"))
    state = open(state, note("Ideas.typ", "new"))

    expect(tabs(state)).toEqual(["Ideas.typ", "Plan.typ"])
    expect(activeTab(state)).toBe("Ideas.typ")
    expect(state.panels[0].tabs[0].note.text).toBe("new")
  })

  it("opening a note that is open in another panel focuses it there", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("Plan.typ"))
    state = open(state, note("Ideas.typ"))

    expect(state.focusedPanelId).toBe(state.panels[0].id)
    expect(activeTab(state)).toBe("Ideas.typ")
    expect(state.panels[1].tabs.map((tab) => tab.id)).toEqual(["Plan.typ"])
  })

  it("opening a note beside opens it in a fresh panel next to the focused one", () => {
    let state = open(initialLayout(), note("Home.typ"))

    state = layout(state, {
      type: "openNote",
      note: note("Ideas.typ"),
      beside: true,
    })

    expect(state.panels).toHaveLength(2)
    expect(state.panels[0].tabs.map((tab) => tab.id)).toEqual(["Home.typ"])
    expect(state.panels[1].tabs.map((tab) => tab.id)).toEqual(["Ideas.typ"])
    expect(state.focusedPanelId).toBe(state.panels[1].id)
    expect(state.panels[1].activeTabId).toBe("Ideas.typ")
  })

  it("opening beside keeps the focused panel's sample tab where it was", () => {
    const state = layout(initialLayout(), {
      type: "openNote",
      note: note("Ideas.typ"),
      beside: true,
    })

    expect(state.panels).toHaveLength(2)
    expect(state.panels[0].tabs.map((tab) => tab.id)).toEqual([SAMPLE_TAB_ID])
    expect(state.panels[1].tabs.map((tab) => tab.id)).toEqual(["Ideas.typ"])
    expect(state.focusedPanelId).toBe(state.panels[1].id)
  })

  it("opening beside a note that is already open focuses its panel instead", () => {
    let state = open(initialLayout(), note("Home.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("Ideas.typ"))
    expect(state.focusedPanelId).toBe(state.panels[1].id)

    state = layout(state, {
      type: "openNote",
      note: note("Home.typ"),
      beside: true,
    })

    expect(state.panels).toHaveLength(2)
    expect(state.focusedPanelId).toBe(state.panels[0].id)
    expect(state.panels[0].activeTabId).toBe("Home.typ")
  })

  it("opening beside at the panel cap opens in the focused panel", () => {
    let state = open(initialLayout(), note("A.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("B.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("C.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("D.typ"))
    expect(state.panels).toHaveLength(4)

    state = layout(state, {
      type: "openNote",
      note: note("E.typ"),
      beside: true,
    })

    expect(state.panels).toHaveLength(4)
    expect(state.panels[3].tabs.map((tab) => tab.id)).toEqual([
      "D.typ",
      "E.typ",
    ])
    expect(state.focusedPanelId).toBe(state.panels[3].id)
  })

  it("closing a tab activates a neighbouring one", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = open(state, note("Plan.typ"))
    state = open(state, note("Work.typ"))
    state = layout(state, {
      type: "activateTab",
      panelId: state.panels[0].id,
      tabId: "Work.typ",
    })

    state = layout(state, { type: "closeTab", tabId: "Work.typ" })

    expect(tabs(state)).toEqual(["Ideas.typ", "Plan.typ"])
    expect(activeTab(state)).toBe("Plan.typ")
  })

  it("closing the last tab of one of several panels removes that panel", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = layout(state, { type: "splitPanel" })
    const secondPanelId = state.panels[1].id
    state = open(state, note("Plan.typ"))
    expect(state.focusedPanelId).toBe(secondPanelId)

    state = layout(state, { type: "closeTab", tabId: "Plan.typ" })

    expect(state.panels).toHaveLength(1)
    expect(tabs(state)).toEqual(["Ideas.typ"])
    expect(state.focusedPanelId).toBe(state.panels[0].id)
  })

  it("the main zone keeps one panel when its last tab closes, empty", () => {
    const state = layout(initialLayout(), {
      type: "closeTab",
      tabId: SAMPLE_TAB_ID,
    })

    expect(state.panels).toHaveLength(1)
    expect(state.panels[0].tabs).toEqual([])
    expect(state.panels[0].activeTabId).toBeUndefined()
  })

  it("splitting opens an empty panel beside the focused one and focuses it", () => {
    const state = layout(initialLayout(), { type: "splitPanel" })

    expect(state.panels).toHaveLength(2)
    expect(state.panels[1].tabs).toEqual([])
    expect(state.focusedPanelId).toBe(state.panels[1].id)
  })

  it("tabs reorder within a panel, clamped to its bounds", () => {
    let state = open(initialLayout(), note("A.typ"))
    state = open(state, note("B.typ"))
    state = open(state, note("C.typ"))

    state = layout(state, {
      type: "reorderTab",
      panelId: state.panels[0].id,
      tabId: "A.typ",
      toIndex: 2,
    })
    expect(tabs(state)).toEqual(["B.typ", "C.typ", "A.typ"])

    state = layout(state, {
      type: "reorderTab",
      panelId: state.panels[0].id,
      tabId: "A.typ",
      toIndex: 99,
    })
    expect(tabs(state)).toEqual(["B.typ", "C.typ", "A.typ"])
  })

  it("reordering leaves other panels alone", () => {
    let state = open(initialLayout(), note("A.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("B.typ"))
    state = layout(state, {
      type: "reorderTab",
      panelId: state.panels[0].id,
      tabId: "A.typ",
      toIndex: 1,
    })

    expect(tabs(state)).toEqual(["A.typ"])
  })

  it("updateNoteText takes a note's new text in, without moving focus", () => {
    let state = open(initialLayout(), note("Ideas.typ", "old"))
    state = open(state, note("Plan.typ", "p"))

    state = layout(state, {
      type: "updateNoteText",
      path: "Ideas.typ",
      text: "changed outside",
    })

    expect(state.panels[0].tabs[0].note.text).toBe("changed outside")
    expect(activeTab(state)).toBe("Plan.typ")
  })

  it("closePath closes the tabs at and below a path", () => {
    let state = open(initialLayout(), note("Work/Ideas.typ"))
    state = open(state, note("Work/Plan.typ"))
    state = open(state, note("Ideas.typ"))

    state = layout(state, { type: "closePath", path: "Work" })

    expect(tabs(state)).toEqual(["Ideas.typ"])
  })

  it("renamePath moves the tabs at and below a path to their new paths", () => {
    let state = open(initialLayout(), note("Work/Ideas.typ"))
    state = open(state, note("Work/Plan.typ"))
    state = open(state, note("Ideas.typ"))
    state = layout(state, {
      type: "activateTab",
      panelId: state.panels[0].id,
      tabId: "Work/Plan.typ",
    })

    state = layout(state, { type: "renamePath", from: "Work", to: "Jobs" })

    expect(tabs(state)).toEqual([
      "Jobs/Ideas.typ",
      "Jobs/Plan.typ",
      "Ideas.typ",
    ])
    expect(activeTab(state)).toBe("Jobs/Plan.typ")
    expect(state.panels[0].tabs[1].note.name).toBe("Plan")
  })

  it("closeAllTabs empties the main zone to one panel", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("Plan.typ"))

    state = layout(state, { type: "closeAllTabs" })

    expect(state.panels).toHaveLength(1)
    expect(state.panels[0].tabs).toEqual([])
    expect(state.focusedPanelId).toBe(state.panels[0].id)
  })

  it("the sidebar collapses and expands", () => {
    const state = layout(initialLayout(), {
      type: "setSidebarCollapsed",
      collapsed: true,
    })
    expect(state.sidebarCollapsed).toBe(true)

    const expanded = layout(state, {
      type: "setSidebarCollapsed",
      collapsed: false,
    })
    expect(expanded.sidebarCollapsed).toBe(false)
  })

  it("the left sidebar holds its tools as tabs that cannot be closed", () => {
    const state = layout(initialLayout(), {
      type: "activateSidebarTool",
      toolId: "files",
    })

    expect(state.sidebarToolId).toBe("files")
    // Tools are fixed: the state has no way to remove one.
    expect("tools" in state).toBe(false)
  })
})
