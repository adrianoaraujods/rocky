import type {
  Client,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import type { Engine } from "@rocky/engine"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import {
  dragTab,
  layOutWindow,
  panelRect,
  pickUp,
  pointOf,
} from "./test-drag.ts"
import { openInNewTab, splitPanel } from "./test-tools.ts"
import { endTreeDrag, startTreeDrag } from "./use-tree-drag.ts"

beforeAll(() => layOutWindow())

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

function fakeEngine(): Engine {
  return {
    compile: async () => ({ frames: [], defs: null, diagnostics: [] }),
    highlight: async () => [],
    prose: async () => [],
    complete: async () => null,
    hover: async () => null,
    configure: async () => {},
    invalidate: async () => [],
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

/** Moves a tab one place with the items of its context menu. */
async function moveFromMenu(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  to: "left" | "right",
) {
  fireEvent.contextMenu(screen.getByRole("tab", { name }))
  await user.click(await screen.findByRole("menuitem", { name: `Move ${to}` }))
}

describe("tabs in the main zone", () => {
  it("a vault with no tabs starts with a New tab in one panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["New tab"])
  })

  it("opening a note from the tree opens a tab in the focused panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))

    expect(tabNames(panels()[0])).toEqual(["Ideas"])
    expect(within(panels()[0]).getByRole("tab", { name: "Ideas" })).toBeTruthy()
  })

  it("opening a note already open focuses its tab instead of adding one", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await splitPanel(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))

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

    await splitPanel(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))

    expect(panels()).toHaveLength(2)
    expect(tabNames(panels()[0])).toEqual(["New tab"])
    expect(tabNames(panels()[1])).toEqual(["Ideas"])
  })

  it("clicking a panel focuses it", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await splitPanel(user)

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

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Close Ideas" }))

    expect(tabNames(panels()[0])).toEqual(["Plan"])
  })

  it("a panel whose last tab closes is removed", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await splitPanel(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Close Plan" }))

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
  })

  it("tabs reorder within their panel from their menu", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Work" }))
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan", "Work"])

    await moveFromMenu(user, "Ideas", "right")
    expect(tabNames(panels()[0])).toEqual(["Plan", "Ideas", "Work"])

    await moveFromMenu(user, "Ideas", "right")
    expect(tabNames(panels()[0])).toEqual(["Plan", "Work", "Ideas"])

    await moveFromMenu(user, "Ideas", "left")
    expect(tabNames(panels()[0])).toEqual(["Plan", "Ideas", "Work"])
  })

  it("a New tab offers what to open", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    const main = within(screen.getByRole("main"))
    expect(main.getByRole("button", { name: "New note" })).toBeTruthy()
    expect(main.getByRole("button", { name: "Switch vault" })).toBeTruthy()
    const quickOpen = main.getByRole("button", { name: "Quick open" })
    expect((quickOpen as HTMLButtonElement).disabled).toBe(false)
    expect(quickOpen.querySelector("kbd")?.textContent).toBe("Ctrl+O")
    await user.click(main.getByRole("button", { name: "Command palette" }))
    expect(
      await screen.findByRole("dialog", { name: "Command palette" }),
    ).toBeTruthy()
  })

  it("the New note shortcut opens the sidebar's name field and opens the note", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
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
      within(screen.getByRole("main")).getByRole("button", {
        name: "Switch vault",
      }),
    )

    expect(screen.getByRole("button", { name: "Open folder…" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Ideas" })).toBeNull()
  })
})

function tabIn(container: HTMLElement, name: string): HTMLElement {
  return within(container).getByRole("tab", { name })
}

/** Opens Ideas and Plan in the first panel, splits, and opens Work there. */
async function twoPanels(user: ReturnType<typeof userEvent.setup>) {
  render(<App client={fakeClient()} pickVault={picks()} />)
  await openVault(user)
  await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
  await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))
  await splitPanel(user)
  await openInNewTab(user, screen.getByRole("button", { name: "Work" }))
}

/** Where the drag in progress says the tab will land. */
function preview() {
  const shown = document.querySelector<HTMLElement>("[data-tab-drop-preview]")
  if (!shown) return undefined
  const px = (name: string) => parseFloat(shown.style.getPropertyValue(name))
  return { x: px("--x"), y: px("--y"), width: px("--w"), height: px("--h") }
}

function dropLabel(): string | undefined {
  return (
    document.querySelector("[data-tab-drop-label]")?.textContent ?? undefined
  )
}

function dragging(): boolean {
  return document.querySelector("[data-tab-drag-overlay]") !== null
}

describe("dragging tabs between panels", () => {
  it("dragging a tab onto another panel's strip moves it there at the drop position", async () => {
    const user = userEvent.setup()
    await twoPanels(user)

    dragTab(tabIn(panels()[0], "Ideas"), { strip: panels()[1], index: 0 })

    expect(tabNames(panels()[0])).toEqual(["Plan"])
    expect(tabNames(panels()[1])).toEqual(["Ideas", "Work"])
  })

  it.each([
    ["left", 1, "Split left"],
    ["right", 2, "Split right"],
    ["top", 1, "Split up"],
    ["bottom", 2, "Split down"],
  ] as const)(
    "dropping a tab on a panel's %s side makes a fresh panel there, as previewed",
    async (at, index, label) => {
      const user = userEvent.setup()
      await twoPanels(user)

      const held = pickUp(tabIn(panels()[0], "Plan"))
      const { x, y } = pointOf({ panel: panels()[1], at })
      held.move(x, y)
      expect(dropLabel()).toBe(label)
      const shown = preview()
      held.drop()

      expect(panels()).toHaveLength(3)
      expect(tabNames(panels()[0])).toEqual(["Ideas"])
      expect(tabNames(panels()[index])).toEqual(["Plan"])
      expect(panelRect(panels()[index])).toEqual(shown)
    },
  )

  it("dropping a tab on a panel's centre joins it", async () => {
    const user = userEvent.setup()
    await twoPanels(user)

    const held = pickUp(tabIn(panels()[0], "Plan"))
    const { x, y } = pointOf({ panel: panels()[1], at: "centre" })
    held.move(x, y)
    expect(dropLabel()).toBe("Move here")
    expect(preview()).toEqual(panelRect(panels()[1]))
    held.drop()

    expect(tabNames(panels()[1])).toEqual(["Work", "Plan"])
  })

  it("a panel emptied by a drag disappears", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await splitPanel(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Work" }))

    dragTab(tabIn(panels()[0], "Ideas"), { strip: panels()[1], index: 1 })

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Work", "Ideas"])
  })

  it("the dropped tab is active and has the keyboard focus", async () => {
    const user = userEvent.setup()
    await twoPanels(user)

    dragTab(tabIn(panels()[0], "Ideas"), { strip: panels()[1], index: 1 })

    const moved = tabIn(panels()[1], "Ideas")
    expect(moved.getAttribute("aria-selected")).toBe("true")
    expect(document.activeElement).toBe(moved)
    expect(panels()[1].hasAttribute("data-focused")).toBe(true)
  })

  it("shows the dragged tab at the pointer, and nothing before it moves", async () => {
    const user = userEvent.setup()
    await twoPanels(user)
    const plan = tabIn(panels()[0], "Plan")
    const at = { pointerId: 1, isPrimary: true, button: 0, buttons: 1 }

    fireEvent.pointerDown(plan, { ...at, clientX: 520, clientY: 60 })
    fireEvent.pointerMove(plan, { ...at, clientX: 523, clientY: 62 })
    expect(dragging()).toBe(false)

    fireEvent.pointerMove(plan, { ...at, clientX: 524, clientY: 63 })
    fireEvent.pointerMove(plan, { ...at, clientX: 700, clientY: 300 })
    const ghost = document.querySelector<HTMLElement>("[data-tab-drag-ghost]")!
    expect(ghost.textContent).toBe("Plan")
    expect(ghost.style.transform).toBe("translate3d(700px, 300px, 0px)")
  })

  it("a click still activates a tab", async () => {
    const user = userEvent.setup()
    await twoPanels(user)

    await user.click(tabIn(panels()[0], "Ideas"))

    expect(tabIn(panels()[0], "Ideas").getAttribute("aria-selected")).toBe(
      "true",
    )
    expect(dragging()).toBe(false)
  })

  it.each([
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
    [
      "the browser taking the pointer",
      () => fireEvent.pointerCancel(window, { pointerId: 1 }),
    ],
    ["the window losing focus", () => fireEvent.blur(window)],
    [
      "a release nobody saw",
      () => fireEvent.pointerMove(window, { pointerId: 1, buttons: 0 }),
    ],
  ])("%s cancels the drag and leaves nothing behind", async (_, cancel) => {
    const user = userEvent.setup()
    await twoPanels(user)
    const held = pickUp(tabIn(panels()[0], "Plan"))
    const { x, y } = pointOf({ panel: panels()[1], at: "centre" })
    held.move(x, y)
    expect(preview()).toBeDefined()

    cancel()

    expect(dragging()).toBe(false)
    expect(document.documentElement.dataset.tabDrag).toBeUndefined()
    held.drop()
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan"])
    expect(tabNames(panels()[1])).toEqual(["Work"])

    // The next drag starts afresh.
    dragTab(tabIn(panels()[0], "Plan"), { panel: panels()[1], at: "centre" })
    expect(tabNames(panels()[1])).toEqual(["Work", "Plan"])
  })

  it("letting go outside the window cancels the drag", async () => {
    const user = userEvent.setup()
    await twoPanels(user)
    const held = pickUp(tabIn(panels()[0], "Plan"))
    held.move(-20, 300)
    expect(preview()).toBeUndefined()
    held.drop()

    expect(dragging()).toBe(false)
    expect(panels()).toHaveLength(2)
  })

  it("ignores a second pointer", async () => {
    const user = userEvent.setup()
    await twoPanels(user)
    const held = pickUp(tabIn(panels()[0], "Plan"))
    const { x, y } = pointOf({ panel: panels()[1], at: "centre" })
    held.move(x, y)

    const other = { pointerId: 2, isPrimary: false, clientX: 5, clientY: 5 }
    fireEvent.pointerDown(tabIn(panels()[0], "Ideas"), other)
    fireEvent.pointerMove(window, { ...other, buttons: 1 })
    fireEvent.pointerUp(window, other)

    expect(dropLabel()).toBe("Move here")
    held.drop()
    expect(tabNames(panels()[1])).toEqual(["Work", "Plan"])
  })

  it("a finger drags after a long press, and scrolls before it", async () => {
    const user = userEvent.setup()
    await twoPanels(user)
    vi.useFakeTimers()
    try {
      const plan = tabIn(panels()[0], "Plan")
      const finger = {
        pointerId: 7,
        isPrimary: true,
        pointerType: "touch",
        button: 0,
        buttons: 1,
      }
      fireEvent.pointerDown(plan, { ...finger, clientX: 520, clientY: 60 })
      fireEvent.pointerMove(plan, { ...finger, clientX: 540, clientY: 60 })
      act(() => void vi.advanceTimersByTime(400))
      expect(dragging()).toBe(false)
      fireEvent.pointerUp(plan, finger)

      fireEvent.pointerDown(plan, { ...finger, clientX: 520, clientY: 60 })
      act(() => void vi.advanceTimersByTime(400))
      expect(dragging()).toBe(true)
      fireEvent.pointerCancel(plan, finger)
      expect(dragging()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

function rightPanels(): HTMLElement[] {
  return screen.queryAllByRole("region", { name: /Right sidebar panel/ })
}

describe("edge sidebars", () => {
  it.each(["left", "right", "top", "bottom"] as const)(
    "a note dropped on the %s window edge gets the edge's tab orientation",
    async (edge) => {
      const user = userEvent.setup()
      render(<App client={fakeClient()} pickVault={picks()} />)
      await openVault(user)
      await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
      await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))

      const held = pickUp(tabIn(panels()[0], "Ideas"))
      const { x, y } = pointOf({ edge })
      held.move(x, y)
      const shown = preview()
      // The left sidebar is there already, with the ribbon on the edge.
      expect(dropLabel()).toBe(
        edge === "left" ? "Move to left sidebar" : `New ${edge} sidebar`,
      )
      held.drop()

      const name = `${edge[0].toUpperCase()}${edge.slice(1)} sidebar panel`
      const sidebar = screen.getByRole("region", { name })
      const tabs =
        edge === "left"
          ? screen.getByRole("region", { name: "Ribbon" })
          : sidebar
      expect(tabNames(tabs)).toContain("Ideas")
      expect(
        within(tabs).getByRole("tablist").getAttribute("aria-orientation"),
      ).toBe(edge === "left" ? "vertical" : "horizontal")
      expect(shown).toEqual(panelRect(sidebar))
    },
  )

  it("tiles sidebar panels and removes the sidebar when its last tab leaves", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))
    dragTab(tabIn(panels()[0], "Ideas"), { edge: "right" })
    dragTab(tabIn(panels()[0], "Plan"), {
      panel: rightPanels()[0],
      at: "centre",
    })
    expect(tabNames(rightPanels()[0])).toEqual(["Ideas", "Plan"])

    dragTab(tabIn(rightPanels()[0], "Plan"), {
      panel: rightPanels()[0],
      at: "bottom",
    })
    expect(rightPanels().map(tabNames)).toEqual([["Ideas"], ["Plan"]])

    for (const title of ["Ideas", "Plan"]) {
      dragTab(tabIn(rightPanels()[0], title), {
        panel: panels()[0],
        at: "centre",
      })
    }
    expect(rightPanels()).toHaveLength(0)
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan"])
  })

  it("keeps a note editable after moving it into a sidebar", async () => {
    const user = userEvent.setup()
    render(
      <App client={fakeClient()} engine={fakeEngine()} pickVault={picks()} />,
    )
    await openVault(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    dragTab(tabIn(panels()[0], "Ideas"), { edge: "right" })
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

    dragTab(screen.getByRole("tab", { name: "Search" }), { edge: "top" })
    const top = screen.getByRole("region", {
      name: "Top sidebar panel",
    })
    expect(tabNames(top)).toEqual(["Search"])

    const copied = pickUp(tabIn(top, "Search"))
    const strip = pointOf({ strip: panels()[0], index: 1 })
    copied.move(strip.x, strip.y)
    expect(dropLabel()).toBe("Open another Search here")
    copied.drop()
    expect(tabNames(top)).toEqual(["Search"])
    expect(tabNames(panels()[0])).toEqual(["Search"])
    expect(document.activeElement).toBe(tabIn(panels()[0], "Search"))

    const refused = pickUp(screen.getByRole("tab", { name: "Backlinks" }))
    refused.move(strip.x, strip.y)
    expect(preview()).toBeUndefined()
    expect(dropLabel()).toBe("Backlinks stays in a sidebar")
    refused.drop()
    expect(tabNames(panels()[0])).toEqual(["Search"])
    expect(screen.getByRole("tab", { name: "Backlinks" })).toBeTruthy()
  })
})

const nodeAt = (path: string, kind: TreeNode["kind"]): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind,
  children: [],
})

/** A vault with notes, a folder with a note, and a file no tab shows. */
function vaultWithFolder(): Client {
  const client = fakeClient()
  return {
    ...client,
    tree: async () => ({
      ...nodeAt("", "folder"),
      children: [
        {
          ...nodeAt("Shelf", "folder"),
          children: [nodeAt("Shelf/Old.typ", "note")],
        },
        nodeAt("Ideas.typ", "note"),
        nodeAt("Plan.typ", "note"),
        nodeAt("Work.typ", "note"),
        nodeAt("Pack.zip", "file"),
      ],
    }),
    linkTarget: async (_from, path) => path.replace(".typ", ""),
  }
}

const row = (path: string) =>
  document.querySelector(`[data-takes-moves] [data-path="${path}"]`)!

async function start(engine?: Engine) {
  const user = userEvent.setup()
  render(<App client={vaultWithFolder()} pickVault={picks()} engine={engine} />)
  await openVault(user)
  await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
  return user
}

describe("dragging from the file tree to a panel", () => {
  const dataTransfer = {
    types: ["text/rocky-path"],
    setData: () => {},
    getData: () => "",
    effectAllowed: "",
    dropEffect: "",
  }

  /** Holds what is dragged over a place of the window. */
  function hold(place: Parameters<typeof pointOf>[0]) {
    const { x, y } = pointOf(place)
    const event = { dataTransfer, clientX: x, clientY: y }
    const over = screen.getByRole("main")
    const taken = !fireEvent.dragOver(over, event)
    return { taken, drop: () => act(() => void fireEvent.drop(over, event)) }
  }
  function pickUpRow(path: string) {
    act(() => void fireEvent.dragStart(row(path), { dataTransfer }))
    return {
      end: () => act(() => void fireEvent.dragEnd(row(path), { dataTransfer })),
    }
  }

  it("opens a file in a new panel on the side it is dropped on", async () => {
    await start()
    pickUpRow("Plan.typ")
    const held = hold({ panel: panels()[0], at: "right" })
    expect(held.taken).toBe(true)
    expect(dropLabel()).toBe("Open to the right")
    held.drop()
    expect(dragging()).toBe(false)
    await vi.waitFor(() => expect(panels()).toHaveLength(2))
    expect(tabNames(panels()[1])).toEqual(["Plan"])
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(tabIn(panels()[1], "Plan")),
    )
  })

  it("opens a file at its place in the row of tabs", async () => {
    await start()
    pickUpRow("Plan.typ")
    hold({ strip: panels()[0], index: 0 }).drop()
    await vi.waitFor(() =>
      expect(tabNames(panels()[0])).toEqual(["Plan", "Ideas"]),
    )
  })

  it("opens a folder as a file tree of it", async () => {
    await start()
    pickUpRow("Shelf")
    hold({ panel: panels()[0], at: "centre" }).drop()
    await vi.waitFor(() =>
      expect(tabNames(panels()[0]).at(-1)).toContain("Files"),
    )
    await vi.waitFor(() =>
      expect(within(panels()[0]).getByRole("tree").textContent).toContain(
        "Old",
      ),
    )
    expect(within(panels()[0]).queryByRole("button", { name: "Plan" })).toBe(
      null,
    )
  })

  it("opens a file in a new sidebar", async () => {
    await start()
    pickUpRow("Plan.typ")
    hold({ edge: "right" }).drop()
    const sidebar = await screen.findByRole("region", {
      name: "Right sidebar panel",
    })
    expect(tabNames(sidebar)).toEqual(["Plan"])
  })

  it("opens every item of one drag", async () => {
    await start()
    act(() =>
      startTreeDrag({
        path: "Plan.typ",
        items: ["Plan.typ", "Work.typ", "Shelf/Old.typ"].map((path) => ({
          path,
          folder: false,
          link: path,
        })),
        files: [],
      }),
    )
    hold({ panel: panels()[0], at: "right" }).drop()
    await vi.waitFor(() =>
      expect(tabNames(panels()[1])).toEqual(["Plan", "Work", "Old"]),
    )
    expect(panels()).toHaveLength(2)
  })

  it("says which file no tab can show", async () => {
    await start()
    act(() =>
      startTreeDrag({
        path: "Pack.zip",
        items: [{ path: "Pack.zip", folder: false, link: "Pack.zip" }],
        files: ["Pack.zip"],
      }),
    )
    const held = hold({ panel: panels()[0], at: "centre" })
    expect(held.taken).toBe(false)
    expect(dropLabel()).toBe("Pack.zip can't open in a tab")
    act(() => endTreeDrag())
  })

  it("leaves nothing behind when the drag is cancelled", async () => {
    await start()
    const { end } = pickUpRow("Plan.typ")
    hold({ panel: panels()[0], at: "right" })
    expect(dragging()).toBe(true)
    end()
    expect(dragging()).toBe(false)
    expect(document.documentElement.hasAttribute("data-tree-drag")).toBe(false)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
  })

  it("puts a link in the middle of the note it is over, focused or not", async () => {
    const user = await start(fakeEngine())
    await splitPanel(user)
    const text = await screen.findByRole("textbox", { name: "Ideas source" })
    pickUpRow("Plan.typ")
    const held = hold({ panel: panels()[0], at: "centre" })
    expect(dropLabel()).toBe("Insert link")
    held.drop()
    await vi.waitFor(() =>
      expect(text.textContent).toContain('#link("Plan")[Plan]'),
    )
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
  })
})
