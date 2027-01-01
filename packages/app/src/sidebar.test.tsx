import type {
  Client,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeAll, describe, expect, it } from "vitest"

import { App } from "./index.ts"
import { dragTab, layOutWindow } from "./test-drag.ts"
import { openInNewTab, splitPanel } from "./test-tools.ts"

beforeAll(() => layOutWindow())

const originalMatchMedia = window.matchMedia

afterEach(() => {
  cleanup()
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  })
})

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image"],
}

const trashed: Trash = { system: false, entries: [] }

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

/** A client over one in-memory vault with three notes to open as tabs. */
function fakeClient(): Client {
  const open: Record<string, string> = {
    "Ideas.typ": "= Ideas\n",
    "Plan.typ": "= Plan\n",
    "Work.typ": "= Work\n",
  }
  return {
    async openVault() {},
    async tree() {
      const children: TreeNode[] = Object.keys(open).map((path) => ({
        name: path,
        path,
        kind: "note",
        children: [],
      }))
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote(path) {
      return open[path] ?? ""
    },
    async writeNote(path, text) {
      open[path] = text
    },
    async recentVaults() {
      return []
    },
    async hasSettings() {
      return true
    },
    async readSettings() {
      return settings
    },
    async writeSettings() {},
    async listSnippets() {
      return []
    },
    async readLayout() {
      return null
    },
    async writeLayout() {},
    async trashed() {
      return trashed
    },
    async restore(path) {
      return path
    },
    async createNote(folder, name) {
      const path = folder ? `${folder}/${name}.typ` : `${name}.typ`
      open[path] = ""
      return path
    },
    createFile: unused,
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
    writeFileBytes: unused,
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    readProperties: unused,
    listProperties: async () => [],
    propertyTypes: async () => [],
    setPropertyType: async () => {},
    setPropertyHidden: async () => {},
    readDictionary: async () => [],
    addWord: async () => {},
    removeWord: async () => {},
    newNoteTemplate: async () => null,
    folderSettings: async () => ({
      settings: { templates: {} },
      inherited: {},
      items: [],
    }),
    changeFolderSettings: async () => {},
    listNotes: unused,
    writeProperties: unused,
    trash: unused,
    addClone: unused,
    removeClone: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    search: unused,
    pendingText: async () => [],
    contentHash: async () => "hash",
    setText: async () => undefined,
    clearText: async () => undefined,
    backlinks: unused,
    sheetBacklinks: async () => [],
    unreadLinks: async () => [],
    unreadable: async () => [],
    usedBy: unused,
    dependents: unused,
    readFile: unused,
    writeFile: unused,
    listPlugins: async () => [],
    readPluginFile: unused,
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    dispose() {},
  }
}

/** Fakes a viewport narrow enough for the sidebar to be a drawer. */
function mockNarrowViewport() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes("max-width: 640px"),
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }),
  })
}

/** Opens the vault the picker offers, from inside the closed drawer. */
async function openVaultFromDrawer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open sidebar" }))
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

/** Opens the vault the picker offers, so the sidebar shows its tree. */
async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

/** The main zone's panels, each a labelled region. */
function panels(): HTMLElement[] {
  return screen
    .getAllByRole("region", { name: /Panel \d+/ })
    .filter((element) => element.tagName === "SECTION")
}

function tabNames(container: HTMLElement): string[] {
  return within(container)
    .getAllByRole("tab")
    .map((tab) => tab.textContent)
}

describe("the sidebar's tools", () => {
  it("are a vertical tablist in the ribbon", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    const ribbon = screen.getByRole("region", { name: "Ribbon" })
    const rail = within(ribbon).getByRole("tablist", { name: "Tools" })
    expect(rail.getAttribute("aria-orientation")).toBe("vertical")
    expect(
      within(rail)
        .getByRole("tab", { name: "Files" })
        .getAttribute("aria-selected"),
    ).toBe("true")
    expect(
      within(rail)
        .getByRole("tab", { name: "Search" })
        .getAttribute("aria-selected"),
    ).toBe("false")
    expect(
      within(rail)
        .getByRole("tab", { name: "Backlinks" })
        .getAttribute("aria-selected"),
    ).toBe("false")
    expect(
      within(rail)
        .getByRole("tab", { name: "Outline" })
        .getAttribute("aria-selected"),
    ).toBe("false")
    expect(within(rail).getAllByRole("tab")).toHaveLength(4)
  })

  it("holds permanent tools that can be dragged but not closed", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    const rail = screen.getByRole("tablist", { name: "Tools" })
    dragTab(within(rail).getByRole("tab", { name: "Files" }), {
      edge: "right",
    })
    const right = screen.getByRole("region", { name: "Right sidebar panel" })
    expect(tabNames(right)).toEqual(["Files"])
    expect(
      within(right).queryByRole("button", { name: "Close Files" }),
    ).toBeNull()
  })

  it("collapses and expands with its toggle, and the ribbon stays", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }))

    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull()

    await user.click(screen.getByRole("button", { name: "Expand sidebar" }))
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy()

    // A tool in the ribbon brings the sidebar back, showing that tool.
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }))
    await user.click(screen.getByRole("tab", { name: "Search" }))
    expect(
      screen.getByRole("button", { name: "Collapse sidebar" }),
    ).toBeTruthy()
    expect(screen.getByRole("region", { name: "Search" })).toBeTruthy()
  })

  it("offers the actions on a vault in the ribbon only while one is open", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    const ribbon = within(screen.getByRole("region", { name: "Ribbon" }))
    const names = () =>
      ribbon
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"))
    expect(names()).toEqual(["Collapse sidebar", "Switch to dark theme"])

    await openVault(user)
    expect(names()).toEqual([
      "Collapse sidebar",
      "Command palette",
      "Trash",
      "Switch to dark theme",
      "Workspace settings",
      "Switch vault",
    ])
    const tree = within(screen.getByRole("navigation", { name: "Vault" }))
    expect(tree.queryByRole("button", { name: "Switch vault" })).toBeNull()

    await user.hover(ribbon.getByRole("button", { name: "Switch vault" }))
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Switch vault",
    )
    await user.click(ribbon.getByRole("button", { name: "Switch vault" }))
    expect(
      await screen.findByRole("button", { name: "Open folder…" }),
    ).toBeTruthy()
    expect(names()).toEqual(["Collapse sidebar", "Switch to dark theme"])
  })

  it("collapses and expands with Ctrl+B and Cmd+B", () => {
    render(<App client={fakeClient()} pickVault={picks()} />)

    fireEvent.keyDown(window, { key: "b", ctrlKey: true })
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeTruthy()
    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull()

    fireEvent.keyDown(window, { key: "b", metaKey: true })
    expect(
      screen.getByRole("button", { name: "Collapse sidebar" }),
    ).toBeTruthy()
    expect(screen.getByRole("button", { name: "Open folder…" })).toBeTruthy()
  })
})

describe("the sidebar on a narrow screen", () => {
  it.each(["left", "right", "top", "bottom"] as const)(
    "opens the %s sidebar as a drawer from its edge",
    async (edge) => {
      mockNarrowViewport()
      const user = userEvent.setup()
      render(<App client={fakeClient()} pickVault={picks()} />)
      await openVaultFromDrawer(user)
      await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
      dragTab(screen.getByRole("tab", { name: "Ideas" }), { edge })
      const edgeName = `${edge[0].toUpperCase()}${edge.slice(1)}`
      const openLabel =
        edge === "left" ? "Open sidebar" : `Open ${edge} sidebar`
      const closeLabel =
        edge === "left" ? "Close sidebar" : `Close ${edge} sidebar`

      // The drop opened the drawer, so the tab shows where it went.
      const drawer = screen.getByRole("dialog", {
        name: `${edgeName} sidebar`,
      })
      expect(within(drawer).getByRole("tab", { name: "Ideas" })).toBeTruthy()

      await user.click(screen.getByRole("button", { name: closeLabel }))
      expect(screen.getByRole("button", { name: openLabel })).toBeTruthy()
      expect(
        screen.queryByRole("region", {
          name: `${edgeName} sidebar panel`,
        }),
      ).toBeNull()

      await user.click(screen.getByRole("button", { name: openLabel }))
      expect(screen.getByRole("tab", { name: "Ideas" })).toBeTruthy()
    },
  )

  it("is a drawer opened by a button and closed after picking a note", async () => {
    mockNarrowViewport()
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)

    expect(screen.queryByRole("button", { name: "Open folder…" })).toBeNull()

    await user.click(screen.getByRole("button", { name: "Open sidebar" }))
    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))

    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull()
    expect(screen.getByRole("tab", { name: "Ideas" })).toBeTruthy()
  })

  it("has the ribbon's actions in the phone's bar when no tab is on the left", async () => {
    mockNarrowViewport()
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVaultFromDrawer(user)
    for (const name of ["Search", "Backlinks", "Outline", "Files"]) {
      if (!screen.queryByRole("tab", { name })) {
        await user.click(screen.getByRole("button", { name: "Open sidebar" }))
      }
      expect(screen.getByRole("button", { name: "Trash" })).toBeTruthy()
      dragTab(screen.getByRole("tab", { name }), { edge: "right" })
      await user.keyboard("{Escape}")
    }
    expect(screen.queryByRole("button", { name: "Open sidebar" })).toBeNull()

    // Before the New tab's.
    await user.click(
      screen.getAllByRole("button", { name: "Command palette" })[0],
    )
    await user.click(
      screen.getByRole("button", { name: /^Workspace settings/ }),
    )
    // The settings are the file tree's, wherever it is.
    expect(
      await screen.findByRole("dialog", { name: "Workspace settings" }),
    ).toBeTruthy()
    await user.keyboard("{Escape}")

    await user.click(
      (await screen.findAllByRole("button", { name: "Command palette" }))[0],
    )
    await user.click(screen.getByRole("button", { name: /^Switch vault/ }))
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Files" })).toBeNull(),
    )
    await user.click(screen.getByRole("button", { name: /^Open.*sidebar$/ }))
    expect(
      await screen.findByRole("button", { name: "Open folder…" }),
    ).toBeTruthy()
  })

  it("has Switch vault in the ribbon inside the left drawer", async () => {
    mockNarrowViewport()
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVaultFromDrawer(user)
    const drawer = within(screen.getByRole("dialog", { name: "Left sidebar" }))
    const ribbon = within(drawer.getByRole("region", { name: "Ribbon" }))

    await user.click(ribbon.getByRole("button", { name: "Switch vault" }))
    expect(
      await screen.findByRole("button", { name: "Open folder…" }),
    ).toBeTruthy()
  })

  it("toggles its drawer with the keybind", () => {
    mockNarrowViewport()
    render(<App client={fakeClient()} pickVault={picks()} />)

    expect(screen.queryByRole("button", { name: "Open folder…" })).toBeNull()
    fireEvent.keyDown(window, { key: "b", ctrlKey: true })
    expect(screen.getByRole("button", { name: "Open folder…" })).toBeTruthy()
    fireEvent.keyDown(window, { key: "b", metaKey: true })
    expect(screen.queryByRole("button", { name: "Open folder…" })).toBeNull()
  })

  it("shows one panel at a time in the main zone", async () => {
    mockNarrowViewport()
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVaultFromDrawer(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])

    await splitPanel(user)
    await user.click(screen.getByRole("button", { name: "Open sidebar" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Plan"])
  })

  it("picks among open tabs with the tab switcher", async () => {
    mockNarrowViewport()
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVaultFromDrawer(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await splitPanel(user)
    await user.click(screen.getByRole("button", { name: "Open sidebar" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))
    expect(tabNames(panels()[0])).toEqual(["Plan"])

    // Two taps: the switcher, then the tab. Plan's panel is the one shown.
    const switchTo = async (name: string) => {
      await user.click(screen.getByRole("button", { name: /^Switch tab/ }))
      const sheet = screen.getByRole("dialog", { name: "Open tabs" })
      await user.click(within(sheet).getByRole("button", { name }))
      expect(screen.queryByRole("dialog", { name: "Open tabs" })).toBeNull()
    }
    await user.click(
      screen.getByRole("button", { name: "Switch tab: Plan, 2 open" }),
    )
    const sheet = screen.getByRole("dialog", { name: "Open tabs" })
    expect(
      within(within(sheet).getByRole("region", { name: "Tabs in Panel 1" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Ideas"])
    expect(
      within(within(sheet).getByRole("region", { name: "Tabs in Panel 2" }))
        .getByRole("button", { name: "Plan" })
        .getAttribute("aria-current"),
    ).toBe("true")
    await user.keyboard("{Escape}")

    await switchTo("Ideas")
    await waitFor(() => expect(tabNames(panels()[0])).toEqual(["Ideas"]))

    await switchTo("Plan")
    await waitFor(() => expect(tabNames(panels()[0])).toEqual(["Plan"]))
  })

  it("closes tabs from the switcher, and the switcher with the last one", async () => {
    mockNarrowViewport()
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVaultFromDrawer(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Open sidebar" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))

    await user.click(
      screen.getByRole("button", { name: "Switch tab: Plan, 2 open" }),
    )
    const sheet = screen.getByRole("dialog", { name: "Open tabs" })
    await user.click(within(sheet).getByRole("button", { name: "Close Plan" }))
    expect(within(sheet).getAllByRole("listitem")).toHaveLength(1)
    await user.click(within(sheet).getByRole("button", { name: "Close Ideas" }))
    expect(screen.queryByRole("dialog", { name: "Open tabs" })).toBeNull()
    expect(screen.getByRole("tab", { name: "New tab" })).toBeTruthy()
  })

  it("keeps the main panel shown while a note in a drawer has the focus", async () => {
    mockNarrowViewport()
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVaultFromDrawer(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await splitPanel(user)
    for (const name of ["Work", "Plan"]) {
      await user.click(screen.getByRole("button", { name: "Open sidebar" }))
      await openInNewTab(user, screen.getByRole("button", { name }))
    }
    // Work goes to a drawer and takes the focus with it.
    dragTab(screen.getByRole("tab", { name: "Work" }), { edge: "right" })
    expect(tabNames(panels()[0])).toEqual(["Plan"])
    await user.keyboard("{Escape}")
    expect(tabNames(panels()[0])).toEqual(["Plan"])
    // And what is opened next joins the panel on screen.
    await user.click(screen.getByRole("button", { name: "Open sidebar" }))
    await user.click(screen.getByRole("button", { name: "New file" }))
    await user.click(
      await screen.findByRole("menuitem", { name: "Typst note" }),
    )
    await user.keyboard("Fresh{Enter}")
    await waitFor(() =>
      expect(tabNames(panels()[0])).toEqual(["Plan", "Fresh"]),
    )
  })
})
