import { describe, expect, it } from "vitest"

import {
  initialLayout as initialLayoutFor,
  layout,
  layoutPanels,
  SIDEBAR_EDGES,
  type LayoutState,
  type Panel,
  type Tab,
  type ToolDefault,
  type Zone,
} from "./layout.ts"
import {
  restoreLayout,
  fileWindow,
  savedPaths,
  savedWindows,
  serializeLayout,
  windowLayout,
  windowOf,
  vaultPaths,
  type RestoreContext,
} from "./layout-persist.ts"
import { TOOLS } from "./test-tools.ts"
import { type Tile, type ZoneKey, zoneTiling } from "./tiling.ts"
import type { OpenedNote } from "./vault-sidebar.tsx"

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

function open(state: LayoutState, path: string): LayoutState {
  return layout(state, { type: "openNote", note: note(path), keep: true })
}

/** What the vault has on restore: every named note, file and plugin. */
function context(
  notes: string[],
  files: string[] = [],
  plugins: string[] = ["image"],
  folders: string[] = ["Work"],
): RestoreContext {
  return {
    folders: new Set(folders),
    notes: new Map(notes.map((path) => [path, note(path, `text of ${path}`)])),
    files: new Set(files),
    pluginEnabled: (id) => plugins.includes(id),
    tools: TOOLS,
  }
}

function label(tab: Tab): string {
  const { content } = tab
  if (content.type === "note") return content.note.path || "(sample)"
  if (content.type === "plugin-file") {
    return `file:${content.file.path}${content.source ? " (source)" : ""}`
  }
  if (content.type === "new-tab") return "(new tab)"
  if (content.type === "terminal") return `terminal:${content.cwd}`
  if (content.type === "web-page") return `web:${content.url}`
  const extra = content.permanent ? "" : "+"
  return `tool:${content.toolId}${extra}${content.query ?? ""}${content.root ? `@${content.root}` : ""}`
}

function outlinePanels(list: Panel[]) {
  return list.map((panel) => {
    const active = panel.tabs.find((tab) => tab.id === panel.activeTabId)
    return {
      tabs: panel.tabs.map(label),
      active: active ? label(active) : undefined,
    }
  })
}

/** The layout without ids: zones, panels and their tabs as labels. */
function outline(state: LayoutState) {
  const panels = outlinePanels
  return {
    main: panels(state.main.panels),
    sidebars: Object.fromEntries(
      Object.entries(state.sidebars).map(([edge, sidebar]) => [
        edge,
        { collapsed: sidebar.collapsed, panels: panels(sidebar.panels) },
      ]),
    ),
  }
}

function focusedTabLabel(state: LayoutState): string | undefined {
  const panel = layoutPanels(state).find((p) => p.id === state.focusedPanelId)
  const tab = panel?.tabs.find((t) => t.id === panel.activeTabId)
  return tab && label(tab)
}

/** A zone's tiling with each panel named by its first tab. */
function tilingOf(zone: Zone, key: ZoneKey = "main") {
  const name = (tile: Tile): unknown =>
    "panelId" in tile
      ? label(zone.panels.find(({ id }) => id === tile.panelId)!.tabs[0])
      : { [tile.axis]: tile.tiles.map(name) }
  return name(zoneTiling(zone, key))
}

/** A beside C, which has B below it. */
function stacked(): LayoutState {
  const split = open(
    layout(open(open(initialLayout(), "A.typ"), "B.typ"), {
      type: "splitPanel",
    }),
    "C.typ",
  )
  return layout(split, {
    type: "moveTab",
    tabId: "B.typ",
    toPanelId: split.main.panels[1].id,
    beside: true,
    side: "bottom",
  })
}

describe("saving and restoring how panels tile", () => {
  it("brings back a zone split in both directions", () => {
    const text = serializeLayout(stacked())
    const restored = restoreLayout(text, context(["A.typ", "B.typ", "C.typ"]))
    expect(tilingOf(restored.main)).toEqual({
      row: ["A.typ", { column: ["C.typ", "B.typ"] }],
    })
  })

  it("closes the gap of a panel whose files are gone", () => {
    const text = serializeLayout(stacked())
    const restored = restoreLayout(text, context(["A.typ", "B.typ"]))
    expect(tilingOf(restored.main)).toEqual({ row: ["A.typ", "B.typ"] })
  })

  it.each([
    [
      "names a panel twice",
      { axis: "row", tiles: [{ panel: 0 }, { panel: 0 }, { panel: 1 }] },
    ],
    ["misses a panel", { axis: "row", tiles: [{ panel: 0 }, { panel: 1 }] }],
    [
      "names a panel there is not",
      { axis: "row", tiles: [{ panel: 0 }, { panel: 1 }, { panel: 7 }] },
    ],
    [
      "has an unknown axis",
      { axis: "spiral", tiles: [{ panel: 0 }, { panel: 1 }, { panel: 2 }] },
    ],
    ["is not a tree", "sideways"],
  ])("lines panels up when the saved tiling %s", (_, tiling) => {
    const saved = JSON.parse(serializeLayout(stacked()))
    saved.main.tiling = tiling
    const restored = restoreLayout(
      JSON.stringify(saved),
      context(["A.typ", "B.typ", "C.typ"]),
    )
    expect(tilingOf(restored.main)).toEqual({
      row: ["A.typ", "C.typ", "B.typ"],
    })
  })

  it("does not write a tiling for zones never split or resized", () => {
    expect(serializeLayout(open(initialLayout(), "A.typ"))).not.toContain(
      "tiling",
    )
  })
})

describe("saving and restoring the layout", () => {
  it("brings back zones, panels, open tabs, extra tool instances and collapsed sidebars", () => {
    let state = initialLayout()
    state = open(state, "A.typ")
    state = open(state, "Work/B.typ")
    state = layout(state, { type: "splitPanel" })
    state = open(state, "C.typ")
    state = layout(state, { type: "openExtraTool", toolId: "search" })
    const searchTab = layoutPanels(state)
      .flatMap((panel) => panel.tabs)
      .find((tab) => tab.id !== "tool:search" && label(tab) === "tool:search+")!
    state = layout(state, {
      type: "setToolQuery",
      tabId: searchTab.id,
      query: "ideas",
    })
    state = layout(state, { type: "openExtraTool", toolId: "files" })
    const filesTab = layoutPanels(state)
      .flatMap((panel) => panel.tabs)
      .find((tab) => label(tab) === "tool:files+")!
    state = layout(state, {
      type: "setToolRoot",
      tabId: filesTab.id,
      root: "Work",
    })
    state = layout(state, {
      type: "moveTabToEdge",
      tabId: "tool:backlinks",
      edge: "bottom",
    })
    state = layout(state, {
      type: "setSidebarCollapsed",
      edge: "left",
      collapsed: true,
    })

    const restored = restoreLayout(
      serializeLayout(state),
      context(["A.typ", "Work/B.typ", "C.typ"]),
    )

    expect(outline(restored)).toEqual(outline(state))
    expect(focusedTabLabel(restored)).toBe(focusedTabLabel(state))
    expect(restored.sidebars.left?.collapsed).toBe(true)
    expect(restored.sidebars.bottom?.collapsed).toBe(false)
  })

  it("resets an extra file tree's root to the vault when its folder is gone", () => {
    let state = layout(initialLayout(), {
      type: "openExtraTool",
      toolId: "files",
    })
    const tree = layoutPanels(state)
      .flatMap((panel) => panel.tabs)
      .find((tab) => label(tab) === "tool:files+")!
    state = layout(state, { type: "setToolRoot", tabId: tree.id, root: "Work" })

    const saved = serializeLayout(state)

    expect(outline(restoreLayout(saved, context([]))).main[0].tabs).toEqual([
      "tool:files+@Work",
    ])
    expect(
      outline(restoreLayout(saved, context([], [], ["image"], []))).main[0]
        .tabs,
    ).toEqual(["tool:files+"])
  })

  it("reads the notes' text from the vault, not from the saved layout", () => {
    const state = open(initialLayout(), "A.typ")
    const saved = serializeLayout(
      layout(state, {
        type: "noteRewritten",
        path: "A.typ",
        text: "unsaved words",
        of: "edits",
      }),
    )

    expect(saved).not.toContain("unsaved words")
    const restored = restoreLayout(saved, context(["A.typ"]))
    const tab = restored.main.panels[0].tabs[0]
    expect(tab.content).toMatchObject({
      type: "note",
      note: { path: "A.typ", name: "A", text: "text of A.typ" },
    })
  })

  it("restores a plugin file's tab when its plugin is on and the file exists", () => {
    let state = initialLayout()
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "image",
      documentType: "image",
      file: { path: "pic.png", name: "pic.png" },
    })

    const saved = serializeLayout(state)

    expect(
      outline(restoreLayout(saved, context([], ["pic.png"]))).main[0].tabs,
    ).toEqual(["file:pic.png"])
    expect(
      outline(restoreLayout(saved, context([], ["pic.png"], []))).main[0].tabs,
    ).toEqual(["(new tab)"])
  })

  it("restores a note shown as source beside the note's own tab", () => {
    let state = open(initialLayout(), "A.typ")
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "code",
      documentType: "code",
      file: { path: "A.typ", name: "A.typ" },
      source: true,
    })

    const restored = restoreLayout(
      serializeLayout(state),
      // A note is a vault file too, and the code plugin is on.
      context(["A.typ"], ["A.typ"], ["image", "code"]),
    )

    expect(restored.main.panels[0].tabs.map((tab) => tab.id)).toEqual([
      "A.typ",
      "source:A.typ",
    ])
    expect(restored.main.panels[0].activeTabId).toBe("source:A.typ")
    expect(restored.main.panels[0].tabs[1].content).toMatchObject({
      type: "plugin-file",
      source: true,
      file: { path: "A.typ", name: "A.typ" },
    })
  })

  it("drops tabs whose file no longer exists without an error", () => {
    let state = initialLayout()
    state = open(state, "Gone.typ")
    state = open(state, "Kept.typ")
    state = layout(state, { type: "splitPanel" })
    state = open(state, "AlsoGone.typ")
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "image",
      documentType: "image",
      file: { path: "gone.png", name: "gone.png" },
    })

    const restored = restoreLayout(
      serializeLayout(state),
      context(["Kept.typ"]),
    )

    expect(outline(restored).main).toEqual([
      { tabs: ["Kept.typ"], active: "Kept.typ" },
    ])
  })

  it("moves the active tab to a neighbour when it was dropped", () => {
    let state = open(open(open(initialLayout(), "A.typ"), "B.typ"), "C.typ")
    state = layout(state, {
      type: "activateTab",
      panelId: state.main.panels[0].id,
      tabId: "B.typ",
    })

    const restored = restoreLayout(
      serializeLayout(state),
      context(["A.typ", "C.typ"]),
    )

    expect(outline(restored).main).toEqual([
      { tabs: ["A.typ", "C.typ"], active: "C.typ" },
    ])
  })

  it("keeps one main panel even when every tab was dropped", () => {
    const state = open(initialLayout(), "A.typ")

    const restored = restoreLayout(serializeLayout(state), context([]))

    expect(outline(restored).main).toEqual([
      { tabs: ["(new tab)"], active: "(new tab)" },
    ])
    expect(restored.focusedPanelId).toBe(restored.main.panels[0].id)
  })

  it.each([
    ["no layout file", null],
    [
      "a layout saved with the welcome tab",
      '{"version":1,"main":{"panels":[{"tabs":[]}]},"sidebars":{}}',
    ],
    [
      "a layout that names the welcome tab",
      '{"version":1,"main":{"panels":[{"tabs":[{"type":"note","path":""}],"active":0}]},"sidebars":{}}',
    ],
    [
      "the layout of a vault nothing was opened in",
      serializeLayout(initialLayout()),
    ],
  ])("shows one New tab for %s", (_what, saved) => {
    const restored = restoreLayout(saved, context([]))
    expect(outline(restored).main).toEqual([
      { tabs: ["(new tab)"], active: "(new tab)" },
    ])
    // As it was before anything was opened: nothing to write.
    expect(serializeLayout(restored)).toBe(serializeLayout(initialLayout()))
  })

  it("restores New tabs beside other tabs and in their own panel", () => {
    let state = layout(open(initialLayout(), "A.typ"), { type: "openNewTab" })
    state = layout(state, { type: "splitPanel" })
    const restored = restoreLayout(serializeLayout(state), context(["A.typ"]))
    expect(outline(restored)).toEqual(outline(state))
    expect(outline(restored).main).toEqual([
      { tabs: ["A.typ", "(new tab)"], active: "(new tab)" },
      { tabs: ["(new tab)"], active: "(new tab)" },
    ])
  })

  it("lists the paths a saved layout needs the vault to resolve", () => {
    let state = open(open(initialLayout(), "A.typ"), "Work/B.typ")
    state = layout(state, {
      type: "openPluginFile",
      keep: true,
      pluginId: "image",
      documentType: "image",
      file: { path: "pic.png", name: "pic.png" },
    })

    expect(savedPaths(serializeLayout(state))).toEqual({
      notes: ["A.typ", "Work/B.typ"],
      files: ["pic.png"],
    })
    expect(savedPaths(null)).toEqual({ notes: [], files: [] })
    expect(savedPaths("{not json")).toEqual({ notes: [], files: [] })
  })
})

function edgeOf(state: LayoutState, tabId: string): string | undefined {
  return SIDEBAR_EDGES.find((edge) =>
    state.sidebars[edge]?.panels.some((panel) =>
      panel.tabs.some((tab) => tab.id === tabId),
    ),
  )
}

describe("tools that declare other default edges", () => {
  const tools: ToolDefault[] = [
    { id: "files", defaultEdge: "left" },
    { id: "search", defaultEdge: "left" },
    { id: "backlinks", defaultEdge: "right" },
    { id: "toc", defaultEdge: "bottom" },
  ]

  it("starts each tool on its own edge in a vault with no layout file", () => {
    const state = initialLayout(tools)
    const restored = restoreLayout(null, { ...context([]), tools })

    for (const result of [state, restored]) {
      expect(edgeOf(result, "tool:files")).toBe("left")
      expect(edgeOf(result, "tool:search")).toBe("left")
      expect(edgeOf(result, "tool:backlinks")).toBe("right")
      expect(edgeOf(result, "tool:toc")).toBe("bottom")
      expect(Object.keys(result.sidebars).toSorted()).toEqual([
        "bottom",
        "left",
        "right",
      ])
    }
  })

  it("keeps a tool where the user moved it, and starts a new tool on its edge", () => {
    let state = initialLayout()
    state = layout(state, {
      type: "moveTabToEdge",
      tabId: "tool:backlinks",
      edge: "top",
    })
    const saved = JSON.parse(serializeLayout(state))
    saved.sidebars.left.panels[0].tabs =
      saved.sidebars.left.panels[0].tabs.filter(
        (tab: { toolId: string }) => tab.toolId !== "toc",
      )

    const restored = restoreLayout(JSON.stringify(saved), {
      ...context([]),
      tools,
    })

    expect(edgeOf(restored, "tool:backlinks")).toBe("top")
    expect(edgeOf(restored, "tool:toc")).toBe("bottom")
    expect(restored.sidebars.bottom?.collapsed).toBe(false)
  })
})

describe("tools whose plugin is off", () => {
  const outlineTool: ToolDefault = { id: "outline", defaultEdge: "right" }

  it("drops a saved tool tab the registry no longer has, with its sidebar", () => {
    const withOutline = [...TOOLS, outlineTool]
    let state = initialLayout(withOutline)
    state = layout(state, { type: "openExtraTool", toolId: "search" })
    expect(edgeOf(state, "tool:outline")).toBe("right")

    const restored = restoreLayout(serializeLayout(state), context([]))

    expect(edgeOf(restored, "tool:outline")).toBeUndefined()
    expect(restored.sidebars.right).toBeUndefined()
    expect(restored.sidebars.left?.panels[0].tabs.map((tab) => tab.id)).toEqual(
      ["tool:files", "tool:search", "tool:backlinks", "tool:toc"],
    )
  })

  it("drops saved extra instances of a tool that cannot have them", () => {
    const state = layout(initialLayout(), {
      type: "openExtraTool",
      toolId: "backlinks",
    })

    const restored = restoreLayout(serializeLayout(state), context([]))

    expect(
      restored.main.panels.flatMap((panel) => panel.tabs).map(label),
    ).toEqual(["(new tab)"])
  })

  it("restores a tool from another plugin when the registry has it", () => {
    const withOutline = [...TOOLS, outlineTool]
    const state = initialLayout(withOutline)

    const restored = restoreLayout(serializeLayout(state), {
      ...context([]),
      tools: withOutline,
    })

    expect(edgeOf(restored, "tool:outline")).toBe("right")
  })
})

/** Two notes side by side and a left sidebar, all resized. */
function resized(): LayoutState {
  let state = open(initialLayout(), "A.typ")
  state = layout(state, { type: "splitPanel" })
  state = open(state, "B.typ")
  state = layout(state, {
    type: "resizeTiles",
    zone: "main",
    path: [],
    sizes: [0.5, 1.5],
  })
  return layout(state, { type: "resizeSidebars", sizes: { left: 412 } })
}

/** The weights of the main zone's side-by-side tiles. */
function weights(state: LayoutState) {
  const tile = zoneTiling(state.main, "main")
  return "tiles" in tile ? tile.tiles.map(({ size }) => size) : []
}

describe("sizes in the saved layout", () => {
  it("brings back resized sidebars and panels, collapsed ones too", () => {
    const state = layout(resized(), {
      type: "setSidebarCollapsed",
      edge: "left",
      collapsed: true,
    })

    const restored = restoreLayout(
      serializeLayout(state),
      context(["A.typ", "B.typ"]),
    )

    expect(restored.sidebars.left).toMatchObject({ collapsed: true, size: 412 })
    expect(weights(restored)).toEqual([0.5, 1.5])
    expect(serializeLayout(restored)).toBe(serializeLayout(state))
  })

  it("saves no size for what was never resized", () => {
    expect(serializeLayout(initialLayout())).not.toContain("size")
  })

  it("ignores sizes that make no sense and keeps the rest of the layout", () => {
    const saved = JSON.parse(serializeLayout(resized()))
    saved.sidebars.left.size = -40
    saved.main.tiling.tiles[0].size = "wide"
    saved.main.tiling.tiles[1].size = 1e9

    const restored = restoreLayout(
      JSON.stringify(saved),
      context(["A.typ", "B.typ"]),
    )

    expect(restored.sidebars.left?.size).toBeUndefined()
    expect(weights(restored)).toEqual([undefined, undefined])
    expect(outline(restored)).toEqual(outline(resized()))
  })
})

describe("a vault without a usable layout", () => {
  const defaults = {
    ...outline(initialLayout()),
    main: [{ tabs: ["(new tab)"], active: "(new tab)" }],
  }

  it("starts with every tool's permanent instance on its default edge", () => {
    const restored = restoreLayout(null, context([]))

    expect(
      TOOLS.map((tool) => [tool.id, edgeOf(restored, `tool:${tool.id}`)]),
    ).toEqual(TOOLS.map((tool) => [tool.id, tool.defaultEdge]))
    expect(outline(restored)).toEqual(defaults)
  })

  it.each([
    ["unreadable text", "{not json"],
    ["a different version", JSON.stringify({ version: 99 })],
    ["a non-layout value", "[1, 2]"],
  ])("falls back to the default layout for %s", (_name, text) => {
    expect(outline(restoreLayout(text, context([])))).toEqual(defaults)
  })

  it("puts a tool missing from the saved layout on its default edge", () => {
    let state = initialLayout()
    state = open(state, "A.typ")
    const saved = JSON.parse(serializeLayout(state))
    // An older layout, from before the Outline tool existed.
    for (const sidebar of Object.values<{
      panels: { tabs: { id: string }[] }[]
    }>(saved.sidebars)) {
      for (const panel of sidebar.panels) {
        panel.tabs = panel.tabs.filter((tab) => tab.id !== "tool:toc")
      }
    }

    const restored = restoreLayout(JSON.stringify(saved), context(["A.typ"]))

    const toc = TOOLS.find((tool) => tool.id === "toc")!
    expect(
      restored.sidebars[toc.defaultEdge]?.panels.some((panel) =>
        panel.tabs.some((tab) => tab.id === "tool:toc"),
      ),
    ).toBe(true)
  })

  it("never lets a tool lose its permanent instance or gain a second one", () => {
    const state = initialLayout()
    const saved = JSON.parse(serializeLayout(state))
    const edge = Object.keys(saved.sidebars)[0]
    const tabs = saved.sidebars[edge].panels[0].tabs
    tabs.push({ ...tabs[0] })

    const restored = restoreLayout(JSON.stringify(saved), context([]))

    const ids = layoutPanels(restored)
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.content.type === "tool" && tab.content.permanent)
      .map((tab) => tab.id)
    expect(ids.toSorted()).toEqual(
      TOOLS.map((tool) => `tool:${tool.id}`).toSorted(),
    )
  })
})

function leaf(path: string, kind: "note" | "file") {
  return {
    name: path.split("/").pop() ?? path,
    path,
    kind,
    children: [],
  }
}

describe("the paths of a vault's tree", () => {
  it("lists notes, other files and folders by path", () => {
    const tree = {
      name: "",
      path: "",
      kind: "folder" as const,
      children: [
        leaf("A.typ", "note"),
        {
          name: "Work",
          path: "Work",
          kind: "folder" as const,
          children: [leaf("Work/pic.png", "file"), leaf("Work/B.typ", "note")],
        },
      ],
    }

    expect(vaultPaths(tree)).toEqual({
      notes: new Set(["A.typ", "Work/B.typ"]),
      files: new Set(["Work/pic.png"]),
      folders: new Set(["Work"]),
    })
  })
})

describe("terminal tabs in the saved layout (issue #100)", () => {
  it("restores fresh shells in existing folders and falls back for missing folders", () => {
    let state = layout(initialLayout(), { type: "openTerminal", cwd: "Work" })
    state = layout(state, { type: "openTerminal", cwd: "Gone" })
    const text = serializeLayout(state)
    const ctx = { ...context([], [], ["terminal"]), terminalsAvailable: true }
    const restored = restoreLayout(text, ctx)
    const tabs = layoutPanels(restored)
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.content.type === "terminal")
    expect(tabs.map(label)).toEqual(["terminal:Work", "terminal:"])
    const oldIds = layoutPanels(state)
      .flatMap((panel) => panel.tabs)
      .map((tab) => tab.id)
    expect(tabs.every((tab) => !oldIds.includes(tab.id))).toBe(true)
    expect(
      layoutPanels(restoreLayout(text, { ...ctx, terminalsAvailable: false }))
        .flatMap((panel) => panel.tabs)
        .some((tab) => tab.content.type === "terminal"),
    ).toBe(false)
    expect(
      layoutPanels(restoreLayout(text, { ...ctx, pluginEnabled: () => false }))
        .flatMap((panel) => panel.tabs)
        .some((tab) => tab.content.type === "terminal"),
    ).toBe(false)
  })
})

function withPages(): LayoutState {
  let state = open(initialLayout(), "A.typ")
  state = layout(state, {
    type: "openWebPage",
    url: "https://example.com/docs",
  })
  return layout(state, { type: "openWebPage" })
}

describe("web page tabs in the saved layout (issue #101)", () => {
  it("keeps each page's address, and the tab showing", () => {
    const restored = restoreLayout(
      serializeLayout(withPages()),
      context(["A.typ"], [], ["web-page"]),
    )

    expect(outline(restored).main).toEqual([
      {
        tabs: ["A.typ", "web:https://example.com/docs", "web:"],
        active: "web:",
      },
    ])
  })

  it("drops them when the plugin is off", () => {
    const restored = restoreLayout(
      serializeLayout(withPages()),
      context(["A.typ"], [], []),
    )

    expect(outline(restored).main).toEqual([
      { tabs: ["A.typ"], active: "A.typ" },
    ])
  })

  it("drops a saved address that is not an http(s) one", () => {
    const text = JSON.stringify({
      version: 1,
      main: {
        panels: [
          {
            tabs: [
              { type: "web-page", url: "file:///etc/passwd" },
              { type: "web-page", url: "javascript:alert(1)" },
              { type: "web-page", url: 3 },
              { type: "web-page", url: "https://ok.example/" },
            ],
          },
        ],
      },
      sidebars: {},
    })

    const restored = restoreLayout(text, context([], [], ["web-page"]))

    expect(outline(restored).main[0].tabs).toEqual(["web:https://ok.example/"])
  })
})

/** The layout of a window with two panels, the second focused. */
function twoPanels() {
  let state = open(initialLayout([]), "A.typ")
  state = open(state, "B.typ")
  return serializeLayout(layout(state, { type: "showBeside", tabId: "B.typ" }))
}

describe("the windows beside the main one in the saved layout", () => {
  const place = { width: 800, height: 600, x: 10, y: 20, maximized: false }

  it("each come back with their panels, tabs and place", () => {
    const window = windowOf(twoPanels(), place)
    const saved = serializeLayout(open(initialLayout(), "Home.typ"), [
      window ?? fileWindow("unread"),
      fileWindow("C.png", { pluginId: "image", documentType: "image" }),
    ])

    const [first, second] = savedWindows(saved)
    expect(first.place).toEqual(place)
    const none = { ...context(["A.typ", "B.typ"], ["C.png"]), tools: [] }
    const restored = restoreLayout(windowLayout(first), none)
    expect(outline(restored).main).toEqual([
      { tabs: ["A.typ"], active: "A.typ" },
      { tabs: ["B.typ"], active: "B.typ" },
    ])
    expect(restored.sidebars).toEqual({})
    expect(restored.focusedPanelId).toBe(restored.main.panels[1].id)
    expect(
      outline(restoreLayout(windowLayout(second), none)).main[0].tabs,
    ).toEqual(["file:C.png"])
    // The main window's own tabs are as they are without the others.
    expect(outline(restoreLayout(saved, context(["Home.typ"]))).main).toEqual([
      { tabs: ["Home.typ"], active: "Home.typ" },
    ])
  })

  it("a file that is gone takes neither its window nor another", () => {
    const saved = serializeLayout(initialLayout(), [
      fileWindow("Gone.typ"),
      fileWindow("A.typ"),
    ])
    const windows = savedWindows(saved)
    expect(windows).toHaveLength(2)
    const tabs = windows.map((window) =>
      outline(
        restoreLayout(windowLayout(window), {
          ...context(["A.typ"]),
          tools: [],
        }),
      ).main.map((panel) => panel.tabs),
    )
    expect(tabs).toEqual([[["(new tab)"]], [["A.typ"]]])
  })

  it("what cannot be read of one leaves the others", () => {
    const { windows, ...rest } = JSON.parse(
      serializeLayout(initialLayout(), [fileWindow("A.typ")]),
    ) as Record<string, unknown[]>
    const text = JSON.stringify({
      ...rest,
      windows: [
        3,
        { main: "none" },
        { ...(windows[0] as object), place: { width: "wide" } },
      ],
    })
    expect(savedWindows(text)).toEqual([fileWindow("A.typ")])
    expect(savedWindows(null)).toEqual([])
  })
})
