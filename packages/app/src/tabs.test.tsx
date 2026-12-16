import type {
  Client,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import type { Engine } from "@rocky/engine"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

// CodeMirror measures text through Range, whose geometry jsdom does not
// implement. A single rectangle is enough for this editor interaction.
const textRect = {
  x: 0,
  y: 0,
  top: 0,
  right: 10,
  bottom: 20,
  left: 0,
  width: 10,
  height: 20,
  toJSON: () => ({}),
} satisfies DOMRect
Object.defineProperties(Range.prototype, {
  getBoundingClientRect: {
    configurable: true,
    value: () => textRect,
  },
  getClientRects: {
    configurable: true,
    value: () => [textRect],
  },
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
    writeFileBytes: unused,
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    readProperties: unused,
    writeProperties: unused,
    trash: unused,
    removeClone: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    search: unused,
    pendingText: async () => [],
    setText: async () => undefined,
    clearText: async () => undefined,
    backlinks: unused,
    usedBy: unused,
    dependents: unused,
    readFile: unused,
    writeFile: unused,
    listPlugins: async () => [],
    readPluginFile: unused,
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    dispose() {},
  }
}

function fakeEngine(): Engine {
  return {
    compile: async () => ({ frames: [], defs: null, diagnostics: [] }),
    highlight: async () => [],
    complete: async () => null,
    hover: async () => null,
    configure: async () => {},
    invalidate: async () => {},
    dispose() {},
  }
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

describe("tabs in the main zone", () => {
  it("starts with the sample tab in one panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Welcome to Rocky"])
  })

  it("opening a note from the tree opens a tab in the focused panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))

    expect(tabNames(panels()[0])).toEqual(["Ideas"])
    expect(within(panels()[0]).getByRole("tab", { name: "Ideas" })).toBeTruthy()
  })

  it("opening a note already open focuses its tab instead of adding one", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Split panel" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Ideas" }))

    expect(panels()).toHaveLength(2)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
    expect(tabNames(panels()[1])).toEqual(["Plan"])
    expect(
      within(panels()[0])
        .getByRole("tab", { name: "Ideas" })
        .getAttribute("aria-selected"),
    ).toBe("true")
  })

  it("a note opened after splitting opens in the new panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Split panel" }))
    await user.click(screen.getByRole("button", { name: "Ideas" }))

    expect(panels()).toHaveLength(2)
    expect(tabNames(panels()[0])).toEqual(["Welcome to Rocky"])
    expect(tabNames(panels()[1])).toEqual(["Ideas"])
  })

  it("clicking a panel focuses it", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Split panel" }))

    expect(panels()[1].hasAttribute("data-focused")).toBe(true)
    expect(panels()[0].hasAttribute("data-focused")).toBe(false)

    await user.click(panels()[0])

    expect(panels()[0].hasAttribute("data-focused")).toBe(true)
    expect(panels()[1].hasAttribute("data-focused")).toBe(false)
  })

  it("tabs close with their close button", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Close Ideas" }))

    expect(tabNames(panels()[0])).toEqual(["Plan"])
  })

  it("a panel whose last tab closes is removed", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Split panel" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Close Plan" }))

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
  })

  it("tabs reorder within their panel with the move buttons", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan", "Work"])

    await user.click(screen.getByRole("button", { name: "Move Ideas right" }))
    expect(tabNames(panels()[0])).toEqual(["Plan", "Ideas", "Work"])

    await user.click(screen.getByRole("button", { name: "Move Ideas right" }))
    expect(tabNames(panels()[0])).toEqual(["Plan", "Work", "Ideas"])

    await user.click(screen.getByRole("button", { name: "Move Ideas left" }))
    expect(tabNames(panels()[0])).toEqual(["Plan", "Ideas", "Work"])
  })

  it("an empty main zone shows shortcuts instead of a panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(
      screen.getByRole("button", { name: "Close Welcome to Rocky" }),
    )

    expect(within(screen.getByRole("main")).queryByRole("tab")).toBeNull()
    const main = within(screen.getByRole("main"))
    expect(main.getByRole("button", { name: "New note" })).toBeTruthy()
    expect(main.getByRole("button", { name: "Switch vault" })).toBeTruthy()
    const quickOpen = main.getByRole("button", { name: "Quick open" })
    expect((quickOpen as HTMLButtonElement).disabled).toBe(false)
  })

  it("the New note shortcut opens the sidebar's name field and opens the note", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(
      screen.getByRole("button", { name: "Close Welcome to Rocky" }),
    )

    await user.click(
      within(screen.getByRole("main")).getByRole("button", {
        name: "New note",
      }),
    )
    const field = await screen.findByRole("textbox", { name: "Note name" })
    await user.type(field, "Fresh{Enter}")

    expect(tabNames(panels()[0])).toEqual(["Fresh"])
  })

  it("the Switch vault shortcut returns to the vault picker", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(
      screen.getByRole("button", { name: "Close Welcome to Rocky" }),
    )

    await user.click(
      within(screen.getByRole("main")).getByRole("button", {
        name: "Switch vault",
      }),
    )

    expect(screen.getByRole("button", { name: "Open folder…" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Ideas" })).toBeNull()
  })
})

/** A stand-in for the browser's drag data, carrying one dragged tab. */
function tabDragData(tabId: string) {
  const values = new Map<string, string>([["text/rocky-tab", tabId]])
  return {
    types: [...values.keys()],
    getData: (type: string) => values.get(type) ?? "",
    setData: (type: string, value: string) => void values.set(type, value),
    effectAllowed: "move",
    dropEffect: "move",
  }
}

/** The strip of one of the main zone's panels. */
function strip(panel: HTMLElement): HTMLElement {
  return within(panel).getByRole("tablist") as unknown as HTMLElement
}

/** The element matching `selector` inside `container`, or an error. */
function found(container: HTMLElement, selector: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(selector)
  if (!element) throw new Error(`no ${selector} here`)
  return element
}

/** Opens Ideas and Plan in the first panel, splits, and opens Work there. */
async function twoPanels(user: ReturnType<typeof userEvent.setup>) {
  render(<App client={fakeClient()} pickVault={picks()} />)
  await openVault(user)
  await user.click(screen.getByRole("button", { name: "Ideas" }))
  await user.click(screen.getByRole("button", { name: "Plan" }))
  await user.click(screen.getByRole("button", { name: "Split panel" }))
  await user.click(screen.getByRole("button", { name: "Work" }))
}

describe("dragging tabs between panels", () => {
  it("dragging a tab onto another panel's strip moves it there at the drop position", async () => {
    const user = userEvent.setup()
    await twoPanels(user)

    const transfer = tabDragData("Ideas.typ")
    fireEvent.dragStart(
      within(panels()[0]).getByRole("tab", { name: "Ideas" }),
      { dataTransfer: transfer },
    )
    // The split panel's strip holds Work; dropping before it lands Ideas
    // there, ahead of Work.
    const work = found(panels()[1], '[data-tab-id="Work.typ"]')
    work.getBoundingClientRect = () => ({ left: 100, width: 50 }) as DOMRect
    fireEvent.dragOver(strip(panels()[1]), {
      dataTransfer: transfer,
      clientX: 50,
    })
    fireEvent.drop(strip(panels()[1]), {
      dataTransfer: transfer,
      clientX: 50,
    })

    expect(tabNames(panels()[0])).toEqual(["Plan"])
    expect(tabNames(panels()[1])).toEqual(["Ideas", "Work"])
  })

  it("dropping a tab on a panel's side makes a fresh panel beside it", async () => {
    const user = userEvent.setup()
    await twoPanels(user)

    const transfer = tabDragData("Plan.typ")
    fireEvent.dragStart(
      within(panels()[0]).getByRole("tab", { name: "Plan" }),
      { dataTransfer: transfer },
    )
    // The drag shows the side drop zones; Plan lands in a fresh panel right
    // of the split one.
    const zone = found(panels()[1], '[data-drop-zone="right"]')
    fireEvent.dragOver(zone, { dataTransfer: transfer })
    fireEvent.drop(zone, { dataTransfer: transfer })

    expect(panels()).toHaveLength(3)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
    expect(tabNames(panels()[1])).toEqual(["Work"])
    expect(tabNames(panels()[2])).toEqual(["Plan"])
  })

  it("a panel emptied by a drag disappears", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Split panel" }))
    await user.click(screen.getByRole("button", { name: "Work" }))

    const transfer = tabDragData("Ideas.typ")
    fireEvent.dragStart(
      within(panels()[0]).getByRole("tab", { name: "Ideas" }),
      { dataTransfer: transfer },
    )
    fireEvent.drop(strip(panels()[1]), { dataTransfer: transfer })

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Work", "Ideas"])
  })

  it("the side drop zones show only while a tab is dragged", async () => {
    const user = userEvent.setup()
    await twoPanels(user)

    const transfer = tabDragData("Ideas.typ")
    const ideas = within(panels()[0]).getByRole("tab", { name: "Ideas" })
    fireEvent.dragStart(ideas, { dataTransfer: transfer })
    expect(panels()[0].querySelector('[data-drop-zone="left"]')).toBeTruthy()
    expect(panels()[1].querySelector('[data-drop-zone="right"]')).toBeTruthy()

    fireEvent.dragEnd(ideas)
    expect(panels()[0].querySelector('[data-drop-zone="left"]')).toBeNull()
    expect(panels()[1].querySelector('[data-drop-zone="right"]')).toBeNull()
  })
})

describe("edge sidebars", () => {
  it.each(["left", "right", "top", "bottom"] as const)(
    "a note dropped on the %s window edge gets the edge's tab orientation",
    async (edge) => {
      const user = userEvent.setup()
      render(<App client={fakeClient()} pickVault={picks()} />)
      await openVault(user)
      await user.click(screen.getByRole("button", { name: "Ideas" }))

      const transfer = tabDragData("Ideas.typ")
      fireEvent.dragStart(
        within(panels()[0]).getByRole("tab", { name: "Ideas" }),
        { dataTransfer: transfer },
      )
      const zone = document.querySelector(`[data-window-edge="${edge}"]`)
      expect(zone).not.toBeNull()
      fireEvent.drop(zone as HTMLElement, { dataTransfer: transfer })

      const name = `${edge[0].toUpperCase()}${edge.slice(1)} sidebar panel`
      const sidebar = screen.getByRole("region", { name })
      expect(tabNames(sidebar)).toContain("Ideas")
      expect(
        within(sidebar).getByRole("tablist").getAttribute("aria-orientation"),
      ).toBe(edge === "left" || edge === "right" ? "vertical" : "horizontal")
    },
  )

  it("tiles sidebar panels and removes the sidebar when its last tab leaves", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))

    for (const tabId of ["Ideas.typ", "Plan.typ"]) {
      const title = tabId === "Ideas.typ" ? "Ideas" : "Plan"
      const transfer = tabDragData(tabId)
      fireEvent.dragStart(
        within(panels()[0]).getByRole("tab", { name: title }),
        { dataTransfer: transfer },
      )
      fireEvent.drop(document.querySelector('[data-window-edge="right"]')!, {
        dataTransfer: transfer,
      })
    }
    const first = screen.getByRole("region", {
      name: "Right sidebar panel",
    })
    const transfer = tabDragData("Plan.typ")
    fireEvent.dragStart(within(first).getByRole("tab", { name: "Plan" }), {
      dataTransfer: transfer,
    })
    fireEvent.drop(found(first, '[data-drop-zone="right"]'), {
      dataTransfer: transfer,
    })

    expect(
      screen.getAllByRole("region", { name: /Right sidebar panel/ }),
    ).toHaveLength(2)

    for (const title of ["Ideas", "Plan"]) {
      const sidebar = screen
        .getAllByRole("region", { name: /Right sidebar panel/ })
        .find((panel) => within(panel).queryByRole("tab", { name: title }))!
      const moved = tabDragData(`${title}.typ`)
      fireEvent.dragStart(within(sidebar).getByRole("tab", { name: title }), {
        dataTransfer: moved,
      })
      fireEvent.drop(strip(panels()[0]), { dataTransfer: moved })
    }
    expect(
      screen.queryByRole("region", { name: /Right sidebar panel/ }),
    ).toBeNull()
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan"])
  })

  it("keeps a note editable after moving it into a sidebar", async () => {
    const user = userEvent.setup()
    render(
      <App client={fakeClient()} engine={fakeEngine()} pickVault={picks()} />,
    )
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    const transfer = tabDragData("Ideas.typ")
    fireEvent.dragStart(
      within(panels()[0]).getByRole("tab", { name: "Ideas" }),
      {
        dataTransfer: transfer,
      },
    )
    fireEvent.drop(document.querySelector('[data-window-edge="right"]')!, {
      dataTransfer: transfer,
    })
    const sidebar = screen.getByRole("region", {
      name: "Right sidebar panel",
    })

    await user.click(within(sidebar).getByRole("button", { name: "Source" }))
    await user.type(
      within(sidebar).getByRole("textbox", { name: "Ideas source" }),
      "!",
    )

    expect(await within(sidebar).findByText("Saved")).toBeTruthy()
  })

  it("moves a permanent tool between sidebars; a main-zone drop opens an extra instance of Search and Files only", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    const transfer = tabDragData("tool:search")
    fireEvent.dragStart(screen.getByRole("tab", { name: "Search" }), {
      dataTransfer: transfer,
    })
    fireEvent.drop(document.querySelector('[data-window-edge="top"]')!, {
      dataTransfer: transfer,
    })
    const top = screen.getByRole("region", {
      name: "Top sidebar panel",
    })
    expect(tabNames(top)).toEqual(["Search"])

    const cloned = tabDragData("tool:search")
    fireEvent.dragStart(within(top).getByRole("tab", { name: "Search" }), {
      dataTransfer: cloned,
    })
    fireEvent.drop(strip(panels()[0]), { dataTransfer: cloned })
    expect(tabNames(top)).toEqual(["Search"])
    expect(tabNames(panels()[0])).toEqual(["Welcome to Rocky", "Search"])

    const refused = tabDragData("tool:backlinks")
    fireEvent.dragStart(screen.getByRole("tab", { name: "Backlinks" }), {
      dataTransfer: refused,
    })
    fireEvent.drop(strip(panels()[0]), { dataTransfer: refused })
    expect(tabNames(panels()[0])).toEqual(["Welcome to Rocky", "Search"])
    expect(screen.getByRole("tab", { name: "Backlinks" })).toBeTruthy()
  })
})
