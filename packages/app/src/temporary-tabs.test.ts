import { describe, expect, it } from "vitest"

import {
  initialLayout,
  layout,
  type LayoutAction,
  type LayoutState,
  tabTitle,
} from "./layout.ts"
import {
  type RestoreContext,
  restoreLayout,
  serializeLayout,
} from "./layout-persist.ts"
import { noteNameOf } from "./paths.ts"
import { TOOLS } from "./test-tools.ts"

const note = (path: string) => ({ path, name: noteNameOf(path), text: "" })

const openNote = (path: string, keep?: boolean): LayoutAction => ({
  type: "openNote",
  note: note(path),
  keep,
})

const openFile = (path: string): LayoutAction => ({
  type: "openPluginFile",
  pluginId: "spreadsheet",
  documentType: "spreadsheet",
  file: { path, name: path },
})

const run = (state: LayoutState, ...actions: LayoutAction[]) =>
  actions.reduce(layout, state)
const start = (...actions: LayoutAction[]) =>
  run(initialLayout(TOOLS), ...actions)

/** The main zone's tabs, by panel, each temporary one as `(title)`. */
const shown = (state: LayoutState) =>
  state.main.panels.map(({ tabs }) =>
    tabs.map((tab) => (tab.temporary ? `(${tabTitle(tab)})` : tabTitle(tab))),
  )

describe("temporary tabs", () => {
  it("gives its place to the next file of any kind", () => {
    const state = start(openNote("A.typ"), openFile("B.xlsx"))

    expect(shown(state)).toEqual([["(B.xlsx)"]])
    expect(state.main.panels[0].activeTabId).toBe("B.xlsx")
  })

  it("takes the same place in the strip", () => {
    const state = start(openNote("A.typ", true), openNote("B.typ"))
    const [{ id }] = state.main.panels

    expect(
      shown(
        run(
          state,
          { type: "reorderTab", panelId: id, tabId: "B.typ", toIndex: 0 },
          openNote("C.typ"),
        ),
      ),
    ).toEqual([["(C)", "A"]])
  })

  it("stays, once kept, and the next file opens in a tab of its own", () => {
    const state = start(
      openNote("A.typ"),
      { type: "keepTab", tabId: "A.typ" },
      openNote("B.typ"),
    )

    expect(shown(state)).toEqual([["A", "(B)"]])
  })

  it("is left alone by what opens in a new tab", () => {
    expect(shown(start(openNote("A.typ"), openNote("B.typ", true)))).toEqual([
      ["(A)", "B"],
    ])
    expect(shown(start(openNote("A.typ"), { type: "openWebPage" }))).toEqual([
      ["(A)", "New web page"],
    ])
    expect(shown(start(openNote("A.typ"), { type: "openTerminal" }))).toEqual([
      ["(A)", "Terminal"],
    ])
  })

  it("never takes the place of a terminal, a web page or a tool", () => {
    const state = start(
      { type: "openTerminal" },
      openNote("A.typ"),
      { type: "openWebPage" },
      openNote("B.typ"),
      { type: "openExtraTool", toolId: "search" },
      openNote("C.typ"),
    )

    expect(shown(state)).toEqual([
      ["Terminal", "(A)", "New web page", "(B)", "search", "(C)"],
    ])
  })

  it("is not replaced when the file is open in another panel", () => {
    const state = start(
      openNote("A.typ"),
      { type: "splitPanel" },
      openNote("B.typ"),
      openNote("A.typ"),
    )

    expect(shown(state)).toEqual([["(A)"], ["(B)"]])
    expect(state.focusedPanelId).toBe(state.main.panels[0].id)
  })

  it("is kept by opening its file in a new tab", () => {
    expect(shown(start(openNote("A.typ"), openNote("A.typ", true)))).toEqual([
      ["A"],
    ])
  })

  it("is kept by a move to another panel, and not by one in its strip", () => {
    const state = start(
      openNote("A.typ", true),
      { type: "splitPanel" },
      openNote("B.typ", true),
      openNote("C.typ"),
    )
    const [first, second] = state.main.panels
    const within = run(state, {
      type: "moveTab",
      tabId: "C.typ",
      toPanelId: second.id,
      toIndex: 0,
    })
    expect(shown(within)).toEqual([["A"], ["(C)", "B"]])

    const across: LayoutAction = {
      type: "moveTab",
      tabId: "C.typ",
      toPanelId: first.id,
    }
    expect(shown(run(state, across))).toEqual([["A", "C"], ["B"]])
    expect(shown(run(state, { ...across, beside: true }))).toEqual([
      ["A"],
      ["C"],
      ["B"],
    ])
    const edge = run(state, {
      type: "moveTabToEdge",
      tabId: "C.typ",
      edge: "right",
    })
    expect(edge.sidebars.right?.panels[0].tabs.at(-1)?.temporary).toBe(
      undefined,
    )
  })

  it("follows a rename", () => {
    const state = start(openNote("A.typ"), {
      type: "renamePath",
      from: "A.typ",
      to: "B.typ",
    })

    expect(shown(state)).toEqual([["(B)"]])
  })

  it("comes back temporary or kept as it was", () => {
    const paths = ["A.typ", "B.xlsx", "C.typ"]
    const context: RestoreContext = {
      notes: new Map(paths.map((path) => [path, note(path)])),
      files: new Set(paths),
      folders: new Set(),
      pluginEnabled: () => true,
      tools: TOOLS,
    }
    const state = start(
      openNote("A.typ", true),
      openFile("B.xlsx"),
      { type: "splitPanel" },
      openNote("C.typ"),
    )
    const text = serializeLayout(state)

    expect(shown(restoreLayout(text, context))).toEqual([
      ["A", "(B.xlsx)"],
      ["(C)"],
    ])
    // As Rocky saved it before there were temporary tabs.
    const before = text.replaceAll(/,\s*"temporary": true/g, "")
    expect(before).not.toContain("temporary")
    expect(shown(restoreLayout(before, context))).toEqual([
      ["A", "B.xlsx"],
      ["C"],
    ])
  })
})
