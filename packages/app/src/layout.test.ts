import type { OpenedNote } from "./vault-sidebar.tsx"
import { describe, expect, it } from "vitest"

import {
  canAddPanel,
  isClosable,
  initialLayout as initialLayoutFor,
  layout,
  layoutPanels,
  SAMPLE_TAB_ID,
  tabTitle,
  tabView,
  type LayoutAction,
  type LayoutState,
  type Tab,
  type ToolDefault,
} from "./layout.ts"
import { TOOLS } from "./test-tools.ts"
import { zoneTiling } from "./tiling.ts"

function initialLayout(tools: readonly ToolDefault[] = TOOLS): LayoutState {
  return initialLayoutFor(tools)
}

function note(path: string, text = ""): OpenedNote {
  return {
    path,
    name: (path.split("/").pop() ?? path).replace(/\.typ$/, ""),
    text,
  }
}

function drawing(path: string) {
  return {
    type: "openPluginFile" as const,
    keep: true,
    pluginId: "excalidraw",
    documentType: "excalidraw",
    file: { path, name: path },
  }
}

/** Opens `opened` in the layout's focused panel, in a tab that stays. */
function open(state: LayoutState, opened: OpenedNote): LayoutState {
  return layout(state, { type: "openNote", note: opened, keep: true })
}

/** The same, in a new panel right of the focused one. */
function beside(state: LayoutState, path: string): LayoutState {
  return layout(state, {
    type: "openNote",
    note: note(path),
    keep: true,
    beside: true,
  })
}

function tabs(state: LayoutState): string[] {
  return state.main.panels[0].tabs.map((tab) => tab.id)
}

function activeTab(state: LayoutState): string | undefined {
  return state.main.panels[0].activeTabId
}

function noteAt(state: LayoutState, tabIndex: number): OpenedNote {
  const content = state.main.panels[0].tabs[tabIndex].content
  if (content.type !== "note") throw new Error("expected a note tab")
  return content.note
}

/** Panel 1 holds A and B; a split panel 2 holds C and is focused. */
function splitState(): LayoutState {
  let state = open(initialLayout(), note("A.typ"))
  state = open(state, note("B.typ"))
  state = layout(state, { type: "splitPanel" })
  return open(state, note("C.typ"))
}

describe("layout state", () => {
  it("starts with one panel showing the sample note and the sidebar open", () => {
    const state = initialLayout()

    expect(state.main.panels).toHaveLength(1)
    expect(tabs(state)).toEqual([SAMPLE_TAB_ID])
    expect(activeTab(state)).toBe(SAMPLE_TAB_ID)
    expect(state.main.panels[0].tabs[0].content.type).toBe("note")
    expect(state.sidebars.left?.collapsed).toBe(false)
    expect(state.focusedPanelId).toBe(state.main.panels[0].id)
  })

  it("opening a note opens a tab in the focused panel, replacing the sample", () => {
    const state = open(initialLayout(), note("Ideas.typ"))

    expect(tabs(state)).toEqual(["Ideas.typ"])
    expect(activeTab(state)).toBe("Ideas.typ")
  })

  it("keeps selected files distinct from vault files and labels them", () => {
    let state = layout(initialLayout(), {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "handle", name: "notes.txt", outside: true },
    })
    const selected = state.main.panels[0].tabs[0]
    expect(selected.id).toBe("selected:handle")
    expect(tabTitle(selected)).toBe("notes.txt (outside vault)")
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "handle", name: "notes.txt" },
    })
    expect(tabs(state)).toEqual(["selected:handle", "handle"])
  })

  it("opens a plugin file and closes it when its plugin turns off", () => {
    let state = layout(initialLayout(), {
      type: "openPluginFile",
      keep: true,
      pluginId: "image",
      documentType: "image",
      file: { path: "Assets/photo.png", name: "photo.png" },
    })

    expect(tabs(state)).toEqual(["Assets/photo.png"])
    expect(activeTab(state)).toBe("Assets/photo.png")
    expect(state.main.panels[0].tabs[0].content).toEqual({
      type: "plugin-file",
      pluginId: "image",
      documentType: "image",
      file: { path: "Assets/photo.png", name: "photo.png" },
    })

    state = layout(state, { type: "closePluginTabs", pluginId: "image" })

    expect(titles(state)).toEqual([["New tab"]])
  })

  it("opens a note's raw source beside its note tab, as its own tab", () => {
    let state = open(initialLayout(), note("Ideas.typ", "= Ideas"))
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "Ideas.typ", name: "Ideas.typ" },
      source: true,
    })

    expect(tabs(state)).toEqual(["Ideas.typ", "source:Ideas.typ"])
    expect(activeTab(state)).toBe("source:Ideas.typ")
    expect(tabTitle(state.main.panels[0].tabs[1])).toBe("Ideas.typ")

    // Opening the source again focuses it instead of adding a third tab.
    state = open(state, note("Ideas.typ", "= Ideas"))
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "Ideas.typ", name: "Ideas.typ" },
      source: true,
    })
    expect(tabs(state)).toEqual(["Ideas.typ", "source:Ideas.typ"])
    expect(activeTab(state)).toBe("source:Ideas.typ")
  })

  it("renames, closes and turns off source tabs with their file", () => {
    const source = {
      type: "openPluginFile" as const,
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "Notes/Ideas.typ", name: "Ideas.typ" },
      source: true,
    }
    let state = layout(initialLayout(), source)

    state = layout(state, {
      type: "renamePath",
      from: "Notes",
      to: "Archive",
    })
    expect(tabs(state)).toEqual(["source:Archive/Ideas.typ"])
    expect(state.main.panels[0].activeTabId).toBe("source:Archive/Ideas.typ")
    const renamed = state.main.panels[0].tabs[0].content
    expect(renamed.type === "plugin-file" && renamed.file.path).toBe(
      "Archive/Ideas.typ",
    )

    expect(
      titles(layout(state, { type: "closePath", path: "Archive/Ideas.typ" })),
    ).toEqual([["New tab"]])
    expect(
      titles(layout(state, { type: "closePluginTabs", pluginId: "code" })),
    ).toEqual([["New tab"]])
  })

  it("reloads the plugin files at a path without moving focus", () => {
    let state = layout(initialLayout(), {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "main.rs", name: "main.rs" },
    })
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "Ideas.typ", name: "Ideas.typ" },
      source: true,
    })
    const revisions = () =>
      state.main.panels[0].tabs.map((tab) =>
        tab.content.type === "plugin-file" ? (tab.content.revision ?? 0) : -1,
      )

    state = layout(state, { type: "reloadPluginFile", path: "main.rs" })
    expect(revisions()).toEqual([1, 0])
    state = layout(state, { type: "reloadPluginFile", path: "Ideas.typ" })
    expect(revisions()).toEqual([1, 1])
    expect(activeTab(state)).toBe("source:Ideas.typ")
    // Opening a file that is open is no reason to read it again.
    const again = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "main.rs", name: "main.rs" },
    })
    expect(again.main.panels[0].tabs[0].content).toMatchObject({ revision: 1 })
    // A path nothing shows changes nothing.
    expect(layout(state, { type: "reloadPluginFile", path: "x.rs" })).toBe(
      state,
    )
  })

  it("opening a note already open focuses its tab and keeps its text current", () => {
    let state = open(initialLayout(), note("Ideas.typ", "old"))
    state = open(state, note("Plan.typ"))
    state = open(state, note("Ideas.typ", "new"))

    expect(tabs(state)).toEqual(["Ideas.typ", "Plan.typ"])
    expect(activeTab(state)).toBe("Ideas.typ")
    expect(noteAt(state, 0).text).toBe("new")
  })

  it("opening a note that is open in another panel focuses it there", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("Plan.typ"))
    state = open(state, note("Ideas.typ"))

    expect(state.focusedPanelId).toBe(state.main.panels[0].id)
    expect(activeTab(state)).toBe("Ideas.typ")
    expect(state.main.panels[1].tabs.map((tab) => tab.id)).toEqual(["Plan.typ"])
  })

  it("focuses the main panel a note opens in while a sidebar has the focus", () => {
    let state = open(initialLayout(), note("A.typ"))
    state = open(state, note("B.typ"))
    state = layout(state, {
      type: "moveTabToEdge",
      tabId: "B.typ",
      edge: "right",
    })
    expect(state.focusedPanelId).toBe(state.sidebars.right?.panels[0].id)

    state = open(state, note("C.typ"))

    expect(state.focusedPanelId).toBe(state.main.panels[0].id)
    expect(activeTab(state)).toBe("C.typ")
  })

  it("closing a tab activates a neighbouring one", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = open(state, note("Plan.typ"))
    state = open(state, note("Work.typ"))
    state = layout(state, {
      type: "activateTab",
      panelId: state.main.panels[0].id,
      tabId: "Work.typ",
    })

    state = layout(state, { type: "closeTab", tabId: "Work.typ" })

    expect(tabs(state)).toEqual(["Ideas.typ", "Plan.typ"])
    expect(activeTab(state)).toBe("Plan.typ")
  })

  it("closing the last tab of one of several panels removes that panel", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = layout(state, { type: "splitPanel" })
    const secondPanelId = state.main.panels[1].id
    state = open(state, note("Plan.typ"))
    expect(state.focusedPanelId).toBe(secondPanelId)

    state = layout(state, { type: "closeTab", tabId: "Plan.typ" })

    expect(state.main.panels).toHaveLength(1)
    expect(tabs(state)).toEqual(["Ideas.typ"])
    expect(state.focusedPanelId).toBe(state.main.panels[0].id)
  })

  it("the main zone's last tab gives way to a New tab, which cannot close", () => {
    const state = layout(initialLayout(), {
      type: "closeTab",
      tabId: SAMPLE_TAB_ID,
    })

    expect(titles(state)).toEqual([["New tab"]])
    const [tab] = state.main.panels[0].tabs
    expect(activeTab(state)).toBe(tab.id)
    expect(isClosable(tab, state.main.panels)).toBe(false)
    expect(layout(state, { type: "closeTab", tabId: tab.id })).toBe(state)
  })

  it("splitting opens a New tab beside the focused panel and focuses it", () => {
    const state = layout(initialLayout(), { type: "splitPanel" })

    expect(titles(state)).toEqual([["Welcome to Rocky"], ["New tab"]])
    expect(state.focusedPanelId).toBe(state.main.panels[1].id)
    const [tab] = state.main.panels[1].tabs
    expect(isClosable(tab, state.main.panels)).toBe(true)
    expect(titles(layout(state, { type: "closeTab", tabId: tab.id }))).toEqual([
      ["Welcome to Rocky"],
    ])
  })

  describe("opening a file to the right", () => {
    it("makes a panel right of the focused one, which keeps its tabs", () => {
      let state = splitState()
      const [first, second] = state.main.panels
      state = layout(state, { type: "focusPanel", panelId: first.id })

      state = beside(state, "D.typ")

      expect(titles(state)).toEqual([["A", "B"], ["D"], ["C"]])
      const [, fresh] = state.main.panels
      expect(state.focusedPanelId).toBe(fresh.id)
      expect(fresh.tabs[0].temporary).toBeUndefined()
      expect(zoneTiling(state.main, "main")).toEqual({
        axis: "row",
        tiles: [
          {
            axis: "row",
            tiles: [{ panelId: first.id }, { panelId: fresh.id }],
          },
          { panelId: second.id },
        ],
      })
    })

    it("does the same for a plugin's file", () => {
      const state = layout(open(initialLayout(), note("A.typ")), {
        ...drawing("Sketch.excalidraw"),
        beside: true,
      })
      expect(titles(state)).toEqual([["A"], ["Sketch.excalidraw"]])
    })

    it("moves the tab of a file that is open there", () => {
      const state = splitState()
      const [first] = state.main.panels
      expect(titles(beside(state, "A.typ"))).toEqual([["B"], ["C"], ["A"]])
      expect(
        titles(
          beside(
            layout(state, { type: "focusPanel", panelId: first.id }),
            "B.typ",
          ),
        ),
      ).toEqual([["A"], ["B"], ["C"]])
    })

    it("leaves a New tab where the file was all the panel had", () => {
      const state = beside(open(initialLayout(), note("A.typ")), "A.typ")
      expect(titles(state)).toEqual([["New tab"], ["A"]])
      expect(state.focusedPanelId).toBe(state.main.panels[1].id)
    })

    it("has no room once the main zone has all its panels", () => {
      let state = splitState()
      expect(canAddPanel(state)).toBe(true)
      state = beside(beside(state, "D.typ"), "E.typ")
      expect(canAddPanel(state)).toBe(false)
    })
  })

  it("tabs reorder within a panel, clamped to its bounds", () => {
    let state = open(initialLayout(), note("A.typ"))
    state = open(state, note("B.typ"))
    state = open(state, note("C.typ"))

    state = layout(state, {
      type: "reorderTab",
      panelId: state.main.panels[0].id,
      tabId: "A.typ",
      toIndex: 2,
    })
    expect(tabs(state)).toEqual(["B.typ", "C.typ", "A.typ"])

    state = layout(state, {
      type: "reorderTab",
      panelId: state.main.panels[0].id,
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
      panelId: state.main.panels[0].id,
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

    expect(noteAt(state, 0).text).toBe("changed outside")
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
      panelId: state.main.panels[0].id,
      tabId: "Work/Plan.typ",
    })

    state = layout(state, { type: "renamePath", from: "Work", to: "Jobs" })

    expect(tabs(state)).toEqual([
      "Jobs/Ideas.typ",
      "Jobs/Plan.typ",
      "Ideas.typ",
    ])
    expect(activeTab(state)).toBe("Jobs/Plan.typ")
    expect(noteAt(state, 1).name).toBe("Plan")
    expect(noteAt(state, 1).path).toBe("Jobs/Plan.typ")
  })

  it("renamePath takes along the tools and terminals of a folder, and leaves files outside the vault", () => {
    let state = layout(initialLayout(), {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "Work/a.rs", name: "a.rs", outside: true },
    })
    const outside = state.main.panels[0].tabs[0]
    state = layout(state, {
      type: "openTerminal",
      cwd: "Work/2024",
      tabId: "t",
    })
    const files: Tab = {
      id: "files",
      content: {
        type: "tool",
        toolId: "files",
        permanent: false,
        root: "Work",
      },
    }
    state.main.panels[0].tabs.push(files)

    state = layout(state, { type: "renamePath", from: "Work", to: "Jobs" })

    expect(state.main.panels[0].tabs).toEqual([
      outside,
      { id: "t", content: { type: "terminal", cwd: "Jobs/2024" } },
      { ...files, content: { ...files.content, root: "Jobs" } },
    ])
  })

  it("a renamed file keeps its view, which a new file of its old name does not get", () => {
    const views = () => state.main.panels[0].tabs.map(tabView)
    let state = layout(initialLayout(), drawing("a.excalidraw"))
    state = layout(state, {
      type: "renamePath",
      from: "a.excalidraw",
      to: "b.excalidraw",
    })
    expect(views()).toEqual(["a.excalidraw"])
    state = layout(state, drawing("a.excalidraw"))
    expect(views()).toEqual(["a.excalidraw", "a.excalidraw#2"])
    state = layout(state, drawing("b.excalidraw"))
    expect(views()).toEqual(["a.excalidraw", "a.excalidraw#2"])
    // The page of one type of file does not go on with another.
    state = layout(state, {
      type: "renamePath",
      from: "b.excalidraw",
      to: "b.csv",
    })
    expect(views()).toEqual(["b.csv", "a.excalidraw#2"])
  })

  it("tells an open editor of a text only when it is not the tab's own", () => {
    const revision = () => {
      const { content } = state.main.panels[0].tabs[0]
      return content.type === "note" ? (content.revision ?? 0) : -1
    }
    let state = open(initialLayout(), note("Ideas.typ", "old"))
    state = layout(state, {
      type: "noteTextSaved",
      path: "Ideas.typ",
      text: "typed",
    })
    expect(noteAt(state, 0).text).toBe("typed")
    state = open(state, note("Ideas.typ", "typed"))
    expect(revision()).toBe(0)
    state = open(state, note("Ideas.typ", "other"))
    expect(revision()).toBe(1)
    state = layout(state, {
      type: "updateNoteText",
      path: "Ideas.typ",
      text: "again",
    })
    expect(revision()).toBe(2)
    expect(noteAt(state, 0).text).toBe("again")
  })

  it("closeAllTabs leaves the main zone one New tab", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    state = layout(state, { type: "splitPanel" })
    state = open(state, note("Plan.typ"))

    state = layout(state, { type: "closeAllTabs" })

    expect(titles(state)).toEqual([["New tab"]])
    expect(state.focusedPanelId).toBe(state.main.panels[0].id)
  })

  describe("moving tabs between panels and splits", () => {
    it("a tab dropped on another panel's strip moves there at the drop position", () => {
      let state = splitState()
      const second = state.main.panels[1]

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: second.id,
        toIndex: 0,
      })

      expect(state.main.panels).toHaveLength(2)
      expect(state.main.panels[0].tabs.map((tab) => tab.id)).toEqual(["B.typ"])
      expect(state.main.panels[1].tabs.map((tab) => tab.id)).toEqual([
        "A.typ",
        "C.typ",
      ])
      expect(state.main.panels[1].activeTabId).toBe("A.typ")
      expect(state.focusedPanelId).toBe(second.id)
    })

    it("a strip drop past the target's tabs clamps to the end", () => {
      let state = splitState()
      const second = state.main.panels[1]

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: second.id,
        toIndex: 99,
      })

      expect(state.main.panels[1].tabs.map((tab) => tab.id)).toEqual([
        "C.typ",
        "A.typ",
      ])
    })

    it("moving a tab within its own panel reorders it", () => {
      let state = open(initialLayout(), note("A.typ"))
      state = open(state, note("B.typ"))
      state = open(state, note("C.typ"))
      const panelId = state.main.panels[0].id

      // A lands where C sits before the move: between B and C.
      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: panelId,
        toIndex: 2,
      })
      expect(tabs(state)).toEqual(["B.typ", "A.typ", "C.typ"])

      // A lands after C: at the end.
      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: panelId,
        toIndex: 3,
      })
      expect(tabs(state)).toEqual(["B.typ", "C.typ", "A.typ"])
    })

    it("moving the active tab leaves a neighbouring one showing in its panel", () => {
      let state = splitState()
      const [first, second] = state.main.panels
      state = layout(state, {
        type: "activateTab",
        panelId: first.id,
        tabId: "A.typ",
      })

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: second.id,
        toIndex: 0,
      })

      expect(state.main.panels[0].activeTabId).toBe("B.typ")
    })

    it("dropping a tab on a panel's side makes a fresh panel beside it", () => {
      let state = splitState()
      const second = state.main.panels[1]

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: second.id,
        beside: true,
        side: "left",
      })

      expect(state.main.panels).toHaveLength(3)
      expect(state.main.panels[0].tabs.map((tab) => tab.id)).toEqual(["B.typ"])
      expect(state.main.panels[1].tabs.map((tab) => tab.id)).toEqual(["A.typ"])
      expect(state.main.panels[1].activeTabId).toBe("A.typ")
      expect(state.main.panels[2].tabs.map((tab) => tab.id)).toEqual(["C.typ"])
      expect(state.focusedPanelId).toBe(state.main.panels[1].id)
    })

    it("a side drop on the right puts the fresh panel after the target", () => {
      let state = splitState()
      const second = state.main.panels[1]

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: second.id,
        beside: true,
        side: "right",
      })

      expect(
        state.main.panels.map((panel) => panel.tabs.map((t) => t.id)),
      ).toEqual([["B.typ"], ["C.typ"], ["A.typ"]])
    })

    it("a drop below a panel stacks the fresh one under it", () => {
      const state = splitState()
      const [first, second] = state.main.panels

      const next = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: second.id,
        beside: true,
        side: "bottom",
      })

      expect(zoneTiling(next.main, "main")).toEqual({
        axis: "row",
        tiles: [
          { panelId: first.id },
          {
            axis: "column",
            tiles: [{ panelId: second.id }, { panelId: next.focusedPanelId }],
          },
        ],
      })
    })

    it("a panel emptied by the move does not count against the cap", () => {
      let state = open(initialLayout(), note("A.typ"))
      for (const name of ["B.typ", "C.typ", "D.typ"]) {
        state = layout(state, { type: "splitPanel" })
        state = open(state, note(name))
      }

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: state.main.panels[3].id,
        beside: true,
        side: "right",
      })

      expect(
        state.main.panels.map((panel) => panel.tabs.map((tab) => tab.id)),
      ).toEqual([["B.typ"], ["C.typ"], ["D.typ"], ["A.typ"]])
    })

    it("a panel emptied by a drag disappears", () => {
      let state = open(initialLayout(), note("A.typ"))
      state = layout(state, { type: "splitPanel" })
      state = open(state, note("B.typ"))
      state = open(state, note("C.typ"))
      const target = state.main.panels[1]

      // The first panel holds only A: dragging it away empties it.
      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: target.id,
        toIndex: 0,
      })

      expect(state.main.panels).toHaveLength(1)
      expect(state.main.panels[0].tabs.map((tab) => tab.id)).toEqual([
        "A.typ",
        "B.typ",
        "C.typ",
      ])
      expect(state.focusedPanelId).toBe(target.id)
    })

    it("the main zone keeps a panel when the last tab drags to a fresh one", () => {
      let state = open(initialLayout(), note("A.typ"))
      const only = state.main.panels[0]

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: only.id,
        beside: true,
        side: "right",
      })

      expect(state.main.panels).toHaveLength(1)
      expect(state.main.panels[0].tabs.map((tab) => tab.id)).toEqual(["A.typ"])
      expect(state.focusedPanelId).toBe(state.main.panels[0].id)
    })

    it("a side drop at the panel cap joins the target's strip", () => {
      let state = open(initialLayout(), note("A.typ"))
      state = open(state, note("B.typ"))
      state = layout(state, { type: "splitPanel" })
      state = open(state, note("C.typ"))
      state = layout(state, { type: "splitPanel" })
      state = open(state, note("D.typ"))
      state = layout(state, { type: "splitPanel" })
      state = open(state, note("E.typ"))
      expect(state.main.panels).toHaveLength(4)
      const target = state.main.panels[3]

      state = layout(state, {
        type: "moveTab",
        tabId: "A.typ",
        toPanelId: target.id,
        beside: true,
        side: "right",
      })

      expect(state.main.panels).toHaveLength(4)
      expect(state.main.panels[3].tabs.map((tab) => tab.id)).toEqual([
        "E.typ",
        "A.typ",
      ])
      expect(state.focusedPanelId).toBe(target.id)
    })

    it("moving an unknown tab or to an unknown panel does nothing", () => {
      const state = initialLayout()

      expect(
        layout(state, {
          type: "moveTab",
          tabId: "Nowhere.typ",
          toPanelId: state.main.panels[0].id,
          toIndex: 0,
        }),
      ).toBe(state)
      expect(
        layout(state, {
          type: "moveTab",
          tabId: SAMPLE_TAB_ID,
          toPanelId: "panel-404",
          toIndex: 0,
        }),
      ).toBe(state)
    })
  })

  it("the sidebar collapses and expands", () => {
    const state = layout(initialLayout(), {
      type: "setSidebarCollapsed",
      collapsed: true,
    })
    expect(state.sidebars.left?.collapsed).toBe(true)

    const expanded = layout(state, {
      type: "setSidebarCollapsed",
      collapsed: false,
    })
    expect(expanded.sidebars.left?.collapsed).toBe(false)
  })

  it("the left sidebar is one panel of four permanent tool tabs", () => {
    const state = initialLayout()
    const panel = state.sidebars.left?.panels[0]

    expect(state.sidebars.left?.panels).toHaveLength(1)
    expect(panel?.tabs.map((tab) => tab.id)).toEqual([
      "tool:files",
      "tool:search",
      "tool:backlinks",
      "tool:toc",
    ])
    expect(panel?.activeTabId).toBe("tool:files")
    expect(panel?.tabs.map((tab) => tab.content)).toEqual([
      { type: "tool", toolId: "files", permanent: true },
      { type: "tool", toolId: "search", permanent: true },
      { type: "tool", toolId: "backlinks", permanent: true },
      { type: "tool", toolId: "toc", permanent: true },
    ])
  })

  it("activating a tool selects its tab in the left sidebar's panel", () => {
    const state = layout(initialLayout(), {
      type: "activateSidebarTool",
      toolId: "search",
    })

    expect(state.sidebars.left?.panels[0].activeTabId).toBe("tool:search")
  })

  it("permanent tool tabs cannot be closed, including by closing all tabs", () => {
    const initial = initialLayout()
    const afterClose = layout(initial, {
      type: "closeTab",
      tabId: "tool:files",
    })
    expect(afterClose.sidebars.left).toEqual(initial.sidebars.left)

    const afterCloseAll = layout(afterClose, { type: "closeAllTabs" })
    expect(afterCloseAll.sidebars.left).toEqual(initial.sidebars.left)
  })

  it("opens uniquely identified extra tools in the focused panel and closes them normally", () => {
    let state = open(initialLayout(), note("Ideas.typ"))
    const focusedPanelId = state.focusedPanelId

    state = layout(state, { type: "openExtraTool", toolId: "search" })
    const search = state.main.panels[0].tabs.at(-1)
    expect(search?.content).toEqual({
      type: "tool",
      toolId: "search",
      permanent: false,
    })
    expect(search?.id).not.toBe("tool:search")
    expect(state.main.panels[0].activeTabId).toBe(search?.id)
    expect(state.focusedPanelId).toBe(focusedPanelId)

    state = layout(state, { type: "openExtraTool", toolId: "files" })
    const files = state.main.panels[0].tabs.at(-1)
    expect(files?.id).not.toBe(search?.id)
    expect(files?.content).toEqual({
      type: "tool",
      toolId: "files",
      permanent: false,
    })

    state = layout(state, { type: "closeTab", tabId: search!.id })
    expect(state.main.panels[0].tabs.map((tab) => tab.id)).toEqual([
      "Ideas.typ",
      files!.id,
    ])
    expect(
      state.sidebars.left?.panels[0].tabs.some(
        (tab) => tab.id === "tool:search",
      ),
    ).toBe(true)
  })

  describe("syncing tools with the registry", () => {
    const outline: ToolDefault = {
      id: "outline",
      name: "Outline",
      defaultEdge: "right",
    }

    it("places a tool new to the layout on its default edge", () => {
      const state = layout(initialLayout(), {
        type: "syncTools",
        tools: [...TOOLS, outline],
      })

      expect(state.sidebars.right?.collapsed).toBe(false)
      expect(state.sidebars.right?.panels[0].tabs.map((tab) => tab.id)).toEqual(
        ["tool:outline"],
      )
      expect(state.sidebars.right?.panels[0].activeTabId).toBe("tool:outline")
    })

    it("adds a tool to an existing sidebar on its edge without activating it", () => {
      const state = layout(initialLayout(), {
        type: "syncTools",
        tools: [...TOOLS, { ...outline, defaultEdge: "left" }],
      })

      expect(state.sidebars.left?.panels[0].tabs.map((tab) => tab.id)).toEqual([
        "tool:files",
        "tool:search",
        "tool:backlinks",
        "tool:toc",
        "tool:outline",
      ])
      expect(state.sidebars.left?.panels[0].activeTabId).toBe("tool:files")
    })

    it("leaves a tool where the user moved it", () => {
      let state = layout(initialLayout([...TOOLS, outline]), {
        type: "moveTabToEdge",
        tabId: "tool:outline",
        edge: "bottom",
      })
      state = layout(state, { type: "syncTools", tools: [...TOOLS, outline] })

      expect(state.sidebars.bottom?.panels[0].tabs[0].id).toBe("tool:outline")
      expect(state.sidebars.right).toBeUndefined()
    })

    it("changes nothing when the layout already has exactly the tools", () => {
      const state = initialLayout()
      expect(layout(state, { type: "syncTools", tools: TOOLS })).toBe(state)
    })

    it("removes a gone tool's permanent and extra tabs and the sidebar it empties", () => {
      let state = initialLayout([...TOOLS, outline])
      state = layout(state, { type: "openExtraTool", toolId: "outline" })
      expect(
        state.main.panels[0].tabs.map((tab) => tab.content),
      ).toContainEqual(expect.objectContaining({ toolId: "outline" }))

      state = layout(state, { type: "syncTools", tools: TOOLS })

      expect(state.sidebars.right).toBeUndefined()
      expect(
        layoutPanels(state)
          .flatMap((panel) => panel.tabs)
          .some((tab) => tab.id.startsWith("tool:outline")),
      ).toBe(false)
      expect(state.sidebars.left?.panels[0].tabs).toHaveLength(4)
      // The focus never points at a removed panel.
      expect(layoutPanels(state).map((panel) => panel.id)).toContain(
        state.focusedPanelId,
      )
    })

    it("hands a sidebar panel's active tab to a neighbour when its tool goes", () => {
      let state = initialLayout()
      state = layout(state, { type: "activateSidebarTool", toolId: "toc" })
      state = layout(state, {
        type: "syncTools",
        tools: TOOLS.filter((tool) => tool.id !== "toc"),
      })

      expect(state.sidebars.left?.panels[0].activeTabId).toBe("tool:files")
    })

    it("names a tool's tab from the registered tools", () => {
      const tab = initialLayout([...TOOLS, outline]).sidebars.right!.panels[0]
        .tabs[0]
      expect(tabTitle(tab, [outline])).toBe("Outline")
      expect(tabTitle(tab)).toBe("outline")
    })
  })

  describe("edge sidebars", () => {
    it.each(["left", "right", "top", "bottom"] as const)(
      "dropping a note on the %s window edge creates an expanded sidebar there",
      (edge) => {
        let state = open(initialLayout(), note("Ideas.typ", "editable"))

        state = layout(state, {
          type: "moveTabToEdge",
          tabId: "Ideas.typ",
          edge,
        })

        expect(state.sidebars[edge]?.collapsed).toBe(false)
        expect(state.sidebars[edge]?.panels).toHaveLength(1)
        expect(
          state.sidebars[edge]?.panels[0].tabs.map((tab) => tab.id),
        ).toEqual(
          edge === "left"
            ? [
                "tool:files",
                "tool:search",
                "tool:backlinks",
                "tool:toc",
                "Ideas.typ",
              ]
            : ["Ideas.typ"],
        )
        expect(state.sidebars[edge]?.panels[0].activeTabId).toBe("Ideas.typ")
        expect(state.focusedPanelId).toBe(state.sidebars[edge]?.panels[0].id)
        expect(state.main.panels).toHaveLength(1)
        expect(titles(state)).toEqual([["New tab"]])
      },
    )

    it("a sidebar disappears when its last tab leaves", () => {
      let state = open(initialLayout(), note("Ideas.typ"))
      state = layout(state, {
        type: "moveTabToEdge",
        tabId: "Ideas.typ",
        edge: "right",
      })

      state = layout(state, {
        type: "moveTab",
        tabId: "Ideas.typ",
        toPanelId: state.main.panels[0].id,
      })

      expect(state.sidebars.right).toBeUndefined()
      expect(state.main.panels[0].tabs.map((tab) => tab.id)).toEqual([
        "Ideas.typ",
      ])
    })

    it("moves permanent tools between sidebars", () => {
      const state = layout(initialLayout(), {
        type: "moveTabToEdge",
        tabId: "tool:search",
        edge: "right",
      })

      expect(state.sidebars.right?.panels[0].tabs.map((tab) => tab.id)).toEqual(
        ["tool:search"],
      )
      expect(state.sidebars.left?.panels[0].tabs.map((tab) => tab.id)).toEqual([
        "tool:files",
        "tool:backlinks",
        "tool:toc",
      ])
    })

    it.each(["files", "search"] as const)(
      "dragging the permanent %s tool into the main zone opens an extra instance",
      (toolId) => {
        const initial = initialLayout()
        const permanentTabs = initial.sidebars.left?.panels[0].tabs
        const target = initial.main.panels[0]

        const state = layout(initial, {
          type: "moveTab",
          tabId: `tool:${toolId}`,
          toPanelId: target.id,
          toIndex: 1,
          extraTools: ["files", "search"],
        })

        const extra = state.main.panels[0].tabs.at(-1)
        expect(extra?.id).not.toBe(`tool:${toolId}`)
        expect(extra?.content).toEqual({
          type: "tool",
          toolId,
          permanent: false,
        })
        expect(state.main.panels[0].activeTabId).toBe(extra?.id)
        expect(state.focusedPanelId).toBe(target.id)
        expect(state.sidebars.left?.panels[0].tabs).toEqual(permanentTabs)
      },
    )

    it("a permanent tool dropped beside a main panel opens an extra in a fresh panel", () => {
      const initial = initialLayout()
      const target = initial.main.panels[0]

      const state = layout(initial, {
        type: "moveTab",
        tabId: "tool:search",
        toPanelId: target.id,
        beside: true,
        side: "right",
        extraTools: ["files", "search"],
      })

      expect(state.main.panels).toHaveLength(2)
      expect(state.main.panels[0].tabs.map((tab) => tab.id)).toEqual([
        SAMPLE_TAB_ID,
      ])
      const extra = state.main.panels[1].tabs[0]
      expect(extra.content).toEqual({
        type: "tool",
        toolId: "search",
        permanent: false,
      })
      expect(state.main.panels[1].activeTabId).toBe(extra.id)
      expect(
        state.sidebars.left?.panels[0].tabs.some(
          (tab) => tab.id === "tool:search",
        ),
      ).toBe(true)
    })

    it("still refuses a main-zone drop of a permanent tool without extras", () => {
      const state = initialLayout()

      expect(
        layout(state, {
          type: "moveTab",
          tabId: "tool:backlinks",
          toPanelId: state.main.panels[0].id,
          extraTools: ["files", "search"],
        }),
      ).toBe(state)
      // Without a tool list, no tool has extras.
      expect(
        layout(state, {
          type: "moveTab",
          tabId: "tool:search",
          toPanelId: state.main.panels[0].id,
        }),
      ).toBe(state)
    })

    it("tiles a sidebar with a fresh panel on a side drop", () => {
      let state = open(initialLayout(), note("A.typ"))
      state = open(state, note("B.typ"))
      state = layout(state, {
        type: "moveTabToEdge",
        tabId: "A.typ",
        edge: "right",
      })
      state = layout(state, {
        type: "moveTabToEdge",
        tabId: "B.typ",
        edge: "right",
      })
      const target = state.sidebars.right!.panels[0]

      state = layout(state, {
        type: "moveTab",
        tabId: "B.typ",
        toPanelId: target.id,
        beside: true,
        side: "right",
      })

      expect(state.sidebars.right?.panels).toHaveLength(2)
      expect(
        state.sidebars.right?.panels.map((panel) =>
          panel.tabs.map((tab) => tab.id),
        ),
      ).toEqual([["A.typ"], ["B.typ"]])
    })
  })
})

/** The titles of the main zone's tabs, panel by panel. */
const titles = (state: LayoutState) =>
  state.main.panels.map((panel) => panel.tabs.map((tab) => tabTitle(tab)))

const terminalTabs = (state: LayoutState) =>
  layoutPanels(state).flatMap((panel) =>
    panel.tabs.filter((tab) => tab.content.type === "terminal"),
  )

const openNew = (state: LayoutState, panelId?: string) =>
  layout(state, { type: "openNewTab", panelId })

describe("a New tab", () => {
  it("opens after the others, each time another one", () => {
    let state = openNew(open(initialLayout(), note("A.typ")))
    expect(titles(state)).toEqual([["A", "New tab"]])
    state = openNew(state)
    expect(titles(state)).toEqual([["A", "New tab", "New tab"]])
    expect(new Set(tabs(state)).size).toBe(3)
    expect(activeTab(state)).toBe(tabs(state)[2])
  })

  it("opens in the panel asked for, and else in the focused one", () => {
    const split = layout(open(initialLayout(), note("A.typ")), {
      type: "splitPanel",
    })
    expect(titles(openNew(split))).toEqual([["A"], ["New tab", "New tab"]])
    const first = split.main.panels[0].id
    const state = openNew(split, first)
    expect(titles(state)).toEqual([["A", "New tab"], ["New tab"]])
    expect(state.focusedPanelId).toBe(first)
  })

  it.each<[string, LayoutAction]>([
    ["B", { type: "openNote", note: note("B.typ"), keep: true }],
    ["B", { type: "openNote", note: note("B.typ") }],
    ["Terminal", { type: "openTerminal" }],
    ["New web page", { type: "openWebPage" }],
    ["search", { type: "openExtraTool", toolId: "search" }],
  ])("gives its place to %s while it shows", (title, action) => {
    let state = openNew(open(initialLayout(), note("A.typ")))
    state = open(state, note("C.typ"))
    state = openNew(state)
    // In the middle, so that its place can be told from the end.
    state = layout(state, {
      type: "reorderTab",
      panelId: state.focusedPanelId,
      tabId: activeTab(state)!,
      toIndex: 1,
    })
    expect(titles(state)).toEqual([["A", "New tab", "C"]])
    expect(titles(layout(state, action))).toEqual([["A", title, "C"]])
  })

  it("stays while another tab shows", () => {
    let state = openNew(open(initialLayout(), note("A.typ")))
    state = layout(state, {
      type: "activateTab",
      panelId: state.focusedPanelId,
      tabId: "A.typ",
    })
    state = open(state, note("B.typ"))
    expect(titles(state)).toEqual([["A", "New tab", "B"]])
  })

  it("gives its place to a tab moved to its panel", () => {
    const split = layout(
      open(open(initialLayout(), note("A.typ")), note("B.typ")),
      { type: "splitPanel" },
    )
    const toPanelId = split.focusedPanelId
    expect(
      titles(layout(split, { type: "moveTab", tabId: "B.typ", toPanelId })),
    ).toEqual([["A"], ["B"]])
    expect(
      titles(
        layout(split, {
          type: "moveTab",
          tabId: "tool:search",
          toPanelId,
          extraTools: ["search"],
        }),
      ),
    ).toEqual([["A", "B"], ["search"]])
  })

  it("is left in the main zone when its last tab moves to a sidebar", () => {
    const state = layout(open(initialLayout(), note("A.typ")), {
      type: "moveTabToEdge",
      tabId: "A.typ",
      edge: "right",
    })
    expect(titles(state)).toEqual([["New tab"]])
  })
})

describe("terminal tabs (issue #99)", () => {
  it("opens a terminal tab in the focused panel, replacing the sample", () => {
    const state = layout(initialLayout(), { type: "openTerminal" })
    const [tab] = terminalTabs(state)
    expect(tab.content).toEqual({ type: "terminal", cwd: "" })
    expect(tabs(state)).toEqual([tab.id])
    expect(activeTab(state)).toBe(tab.id)
  })

  it("opens every terminal as a new tab, never focusing an earlier one", () => {
    let state = open(initialLayout(), note("A.typ"))
    state = layout(state, { type: "openTerminal" })
    state = layout(state, { type: "openTerminal" })
    const found = terminalTabs(state)
    expect(found).toHaveLength(2)
    expect(found[0].id).not.toBe(found[1].id)
    expect(activeTab(state)).toBe(found[1].id)
  })

  it("opens a terminal beside, as a second panel, for two side by side", () => {
    let state = layout(initialLayout(), { type: "openTerminal" })
    state = layout(state, { type: "openTerminal", beside: true })
    expect(state.main.panels).toHaveLength(2)
    expect(state.main.panels.map((panel) => panel.tabs.length)).toEqual([1, 1])
    expect(state.focusedPanelId).toBe(state.main.panels[1].id)
  })

  it("starts in the folder it is given", () => {
    const state = layout(initialLayout(), {
      type: "openTerminal",
      cwd: "Projects/Rocky",
    })
    expect(terminalTabs(state)[0].content).toEqual({
      type: "terminal",
      cwd: "Projects/Rocky",
    })
  })

  it("titles a terminal by its folder", () => {
    const root = layout(initialLayout(), { type: "openTerminal" })
    const inFolder = layout(initialLayout(), {
      type: "openTerminal",
      cwd: "Projects/Rocky",
    })
    expect(tabTitle(terminalTabs(root)[0])).toBe("Terminal")
    expect(tabTitle(terminalTabs(inFolder)[0])).toBe("Terminal: Rocky")
  })

  it("closes with closeTab and moves between panels like any tab", () => {
    let state = layout(initialLayout(), { type: "openTerminal" })
    state = layout(state, { type: "splitPanel" })
    const [tab] = terminalTabs(state)
    state = layout(state, {
      type: "moveTab",
      tabId: tab.id,
      toPanelId: state.main.panels[1].id,
    })
    expect(terminalTabs(state)).toHaveLength(1)
    state = layout(state, { type: "closeTab", tabId: tab.id })
    expect(terminalTabs(state)).toHaveLength(0)
  })

  it("focuses the panel of a terminal that is activated", () => {
    let state = layout(initialLayout(), { type: "openTerminal" })
    state = layout(state, { type: "openTerminal", beside: true })
    const first = state.main.panels[0]
    state = layout(state, {
      type: "activateTab",
      panelId: first.id,
      tabId: first.tabs[0].id,
    })
    expect(state.focusedPanelId).toBe(first.id)
  })

  it("closes every terminal tab when asked (a vault that offers none)", () => {
    let state = layout(initialLayout(), { type: "openTerminal" })
    state = layout(state, { type: "openTerminal", beside: true })
    state = layout(state, { type: "closeTerminals" })
    expect(terminalTabs(state)).toHaveLength(0)
    expect(state.main.panels.length).toBeGreaterThan(0)
  })
})

function webTabs(state: LayoutState) {
  return layoutPanels(state).flatMap((panel) =>
    panel.tabs.filter((tab) => tab.content.type === "web-page"),
  )
}

describe("web page tabs (issue #101)", () => {
  it("opens a web page in the focused panel, replacing the sample, as a tab of its own each time", () => {
    let state = layout(initialLayout(), {
      type: "openWebPage",
      url: "https://example.com/docs",
    })
    state = layout(state, {
      type: "openWebPage",
      url: "https://example.com/docs",
    })

    const opened = webTabs(state)
    expect(opened).toHaveLength(2)
    expect(opened[0].id).not.toBe(opened[1].id)
    expect(tabs(state)).toEqual(opened.map((tab) => tab.id))
    expect(activeTab(state)).toBe(opened[1].id)
    expect(opened[0].content).toMatchObject({
      type: "web-page",
      url: "https://example.com/docs",
    })
  })

  it("opens a blank web page when no address is given", () => {
    const state = layout(initialLayout(), { type: "openWebPage" })

    expect(webTabs(state)[0].content).toMatchObject({
      type: "web-page",
      url: "",
    })
  })

  it("follows the page's address and title as it navigates", () => {
    let state = layout(initialLayout(), {
      type: "openWebPage",
      url: "https://example.com/",
    })
    const id = webTabs(state)[0].id

    state = layout(state, {
      type: "webPageChanged",
      tabId: id,
      url: "https://example.com/next",
      title: "Next page",
    })

    expect(webTabs(state)[0].content).toMatchObject({
      url: "https://example.com/next",
      title: "Next page",
    })
    expect(tabTitle(webTabs(state)[0])).toBe("Next page")
  })

  it("titles a tab by the host while the page has no title, and a blank one 'New web page'", () => {
    let state = layout(initialLayout(), {
      type: "openWebPage",
      url: "https://docs.example.com/guide?q=1",
    })
    state = layout(state, { type: "openWebPage" })

    const [withUrl, blank] = webTabs(state)
    expect(tabTitle(withUrl)).toBe("docs.example.com")
    expect(tabTitle(blank)).toBe("New web page")
  })

  it("closes every web page tab when its plugin is off or unavailable", () => {
    let state = open(initialLayout(), note("A.typ"))
    state = layout(state, {
      type: "openWebPage",
      url: "https://example.com/",
    })
    state = layout(state, { type: "closeWebPages" })

    expect(webTabs(state)).toHaveLength(0)
    expect(tabs(state)).toEqual(["A.typ"])
  })
})

describe("resizing zones and panels", () => {
  it("sets a sidebar's size, keeps it through a collapse and resets it", () => {
    let state = layout(initialLayout(), {
      type: "resizeSidebars",
      sizes: { left: 400, right: 200 },
    })
    expect(state.sidebars.left?.size).toBe(400)
    // An edge without a sidebar gets none by being resized.
    expect(state.sidebars.right).toBeUndefined()

    state = layout(state, { type: "setSidebarCollapsed", collapsed: true })
    state = layout(state, { type: "setSidebarCollapsed", collapsed: false })
    expect(state.sidebars.left?.size).toBe(400)

    state = layout(state, {
      type: "resizeSidebars",
      sizes: { left: undefined },
    })
    expect(state.sidebars.left?.size).toBeUndefined()
  })

  it("sets the weights of one group's tiles only, in any zone", () => {
    let state = layout(open(initialLayout(), note("A.typ")), {
      type: "splitPanel",
    })
    state = layout(state, {
      type: "resizeTiles",
      zone: "main",
      path: [],
      sizes: [1.4, 0.6],
    })
    const [first, second] = state.main.panels
    expect(zoneTiling(state.main, "main")).toEqual({
      axis: "row",
      tiles: [
        { panelId: first.id, size: 1.4 },
        { panelId: second.id, size: 0.6 },
      ],
    })
    expect(state.sidebars.left?.tiling).toBeUndefined()

    // An edge without a sidebar gets none by being resized.
    expect(
      layout(state, {
        type: "resizeTiles",
        zone: "right",
        path: [],
        sizes: [1, 1],
      }).sidebars.right,
    ).toBeUndefined()

    // An even share is not kept as a size.
    state = layout(state, {
      type: "resizeTiles",
      zone: "main",
      path: [],
      sizes: [undefined, undefined],
    })
    expect(JSON.stringify(state.main.tiling)).not.toContain("size")
  })
})
