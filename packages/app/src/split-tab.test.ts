import { describe, expect, it } from "vitest"

import {
  copyIdFor,
  initialLayout,
  layout,
  type LayoutAction,
  layoutPanels,
  type LayoutState,
  newTerminalTabId,
  openTabOf,
  renamedTabId,
  SAMPLE_TAB_ID,
  type Tab,
} from "./layout.ts"
import { restoreLayout, serializeLayout } from "./layout-persist.ts"
import { TOOLS } from "./test-tools.ts"
import { zoneTiling } from "./tiling.ts"

const note = (path: string, text = ""): LayoutAction => ({
  type: "openNote",
  note: { path, name: path.replace(".typ", ""), text },
  keep: true,
})

const code = (path: string, source?: boolean): LayoutAction => ({
  type: "openPluginFile",
  pluginId: "code",
  documentType: "code",
  file: { path, name: path },
  source,
  keep: true,
})

const run = (...actions: LayoutAction[]) =>
  actions.reduce(layout, initialLayout(TOOLS))

const split = (tabId: string, side: "right" | "bottom" = "right") =>
  ({ type: "splitTab", tabId, side }) as const

const ids = (state: LayoutState) =>
  state.main.panels.map(({ tabs }) => tabs.map(({ id }) => id))

const allTabs = (state: LayoutState): Tab[] =>
  layoutPanels(state).flatMap(({ tabs }) => tabs)

const textOf = ({ content }: Tab) =>
  content.type === "note" ? content.note.text : undefined

describe("splitting a tab", () => {
  it("opens its file in a second tab, and leaves the tab where it is", () => {
    const before = run(note("A.typ"), note("B.typ", "text"), note("C.typ"))
    const copy = copyIdFor(before, "B.typ")
    const after = layout(before, split("B.typ"))

    expect(copy).not.toBe("B.typ")
    expect(ids(after)).toEqual([["A.typ", "B.typ", "C.typ"], [copy]])
    expect(after.main.panels[0].activeTabId).toBe("C.typ")
    expect(after.focusedPanelId).toBe(after.main.panels[1].id)
    expect(textOf(after.main.panels[1].tabs[0])).toBe("text")
  })

  it("puts the new panel below", () => {
    const after = layout(run(note("A.typ")), split("A.typ", "bottom"))

    expect(zoneTiling(after.main, "main")).toMatchObject({ axis: "column" })
  })

  it("gives each further tab of the file an id of its own", () => {
    let state = run(note("A.typ"))
    state = layout(state, split("A.typ"))
    state = layout(state, split(copyIdFor(run(note("A.typ")), "A.typ")))

    expect(new Set(ids(state).flat()).size).toBe(3)
  })

  it("does nothing without room for a panel", () => {
    let state = run(note("A.typ"))
    for (let i = 0; i < 3; i++) state = layout(state, split("A.typ"))

    expect(layout(state, split("A.typ"))).toBe(state)
  })

  it("opens the same page, or a terminal in the same folder", () => {
    const terminal = newTerminalTabId()
    let state = run({ type: "openWebPage", url: "https://a.example/" })
    state = layout(state, split(allTabs(state)[0].id))
    state = layout(state, {
      type: "openTerminal",
      tabId: terminal,
      cwd: "Work",
    })
    state = layout(state, { ...split(terminal), terminalId: "terminal:new" })
    const contents = state.main.panels.map(({ tabs }) =>
      tabs.map(({ id, content }) =>
        content.type === "web-page"
          ? content.url
          : content.type === "terminal" && `${id} ${content.cwd}`,
      ),
    )

    expect(contents).toEqual([
      ["https://a.example/"],
      ["https://a.example/", `${terminal} Work`],
      ["terminal:new Work"],
    ])
  })

  it("leaves a permanent tool and the sample alone", () => {
    const state = initialLayout(TOOLS)

    expect(layout(state, split("tool:files"))).toBe(state)
    expect(layout(state, split(SAMPLE_TAB_ID))).toBe(state)
  })
})

describe("a file in two tabs", () => {
  const twice = () => layout(run(note("Work/A.typ")), split("Work/A.typ"))
  const copy = copyIdFor(run(note("Work/A.typ")), "Work/A.typ")

  it("shows the tab of the focused panel when it is opened again", () => {
    let state = layout(twice(), note("B.typ"))
    state = layout(state, note("Work/A.typ"))
    expect(state.main.panels[1].activeTabId).toBe(copy)

    state = layout(state, {
      type: "focusPanel",
      panelId: state.main.panels[0].id,
    })
    expect(openTabOf(state, "Work/A.typ")?.id).toBe("Work/A.typ")
    expect(ids(layout(state, note("Work/A.typ")))).toEqual(ids(state))
  })

  it("shows the second one when that is all that is left", () => {
    let state = layout(twice(), { type: "closeTab", tabId: "Work/A.typ" })
    state = layout(state, note("Work/A.typ"))

    expect(ids(state)).toEqual([[copy]])
  })

  it("renames both, and follows with either's id", () => {
    const renamed = layout(twice(), {
      type: "renamePath",
      from: "Work",
      to: "Done",
    })

    expect(ids(renamed)).toEqual([
      ["Done/A.typ"],
      [renamedTabId(copy, "Work", "Done")],
    ])
    expect(renamed.main.panels[1].activeTabId).toBe(
      renamed.main.panels[1].tabs[0].id,
    )
    expect(
      allTabs(renamed).flatMap(({ content }) =>
        content.type === "note" ? [content.note.path] : [],
      ),
    ).toEqual(["Done/A.typ", "Done/A.typ"])
  })

  it("gives a saved text to both", () => {
    const saved = layout(twice(), {
      type: "noteTextSaved",
      path: "Work/A.typ",
      text: "new",
    })

    expect(saved.main.panels.map(({ tabs }) => textOf(tabs[0]))).toEqual([
      "new",
      "new",
    ])
  })

  it("keeps a note's raw text apart", () => {
    let state = run(note("A.typ"), code("A.typ", true))
    state = layout(state, split("source:A.typ"))
    const id = state.main.panels[1].tabs[0].id

    expect(renamedTabId(id, "A.typ", "B.typ")).toBe(
      id.replace("A.typ", "B.typ"),
    )
    expect(openTabOf(state, "A.typ")?.id).toBe("A.typ")
    expect(openTabOf(state, "source:A.typ")?.id).toBe(id)
  })

  it("comes back in both when the vault is opened again", () => {
    const restored = restoreLayout(
      serializeLayout(layout(twice(), code("main.rs"))),
      {
        notes: new Map([
          ["Work/A.typ", { path: "Work/A.typ", name: "A", text: "" }],
        ]),
        files: new Set(["Work/A.typ", "main.rs"]),
        folders: new Set(["Work"]),
        tools: TOOLS,
        pluginEnabled: () => true,
        terminalsAvailable: false,
      },
    )

    expect(ids(restored)).toEqual([["Work/A.typ"], [copy, "main.rs"]])
  })
})
