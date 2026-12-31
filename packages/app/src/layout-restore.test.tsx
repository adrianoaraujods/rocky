import type {
  Client,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { act, cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import { initialLayout, layout, type LayoutState } from "./layout.ts"
import { openInNewTab, splitPanel, TOOLS } from "./test-tools.ts"
import { serializeLayout } from "./layout-persist.ts"
import type { OpenedNote } from "./vault-sidebar.tsx"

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

/** What the fake vault kept and was asked to write. */
type FakeVault = {
  layout: string | null
  layoutWrites: string[]
  settingsWrites: number
}

/** A client over one in-memory vault with three notes, a saved layout and a log of writes. */
function fakeClient(saved: string | null = null): [Client, FakeVault] {
  const open: Record<string, string> = {
    "Ideas.typ": "= Ideas\n",
    "Plan.typ": "= Plan\n",
    "Work.typ": "= Work\n",
  }
  const vault: FakeVault = {
    layout: saved,
    layoutWrites: [],
    settingsWrites: 0,
  }
  const client: Client = {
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
    async writeSettings() {
      vault.settingsWrites += 1
    },
    async listSnippets() {
      return []
    },
    async readLayout() {
      return vault.layout
    },
    async writeLayout(text) {
      vault.layout = text
      vault.layoutWrites.push(text)
    },
    async trashed() {
      return trashed
    },
    async restore(path) {
      return path
    },
    writeFile: unused,
    listPlugins: async () => [],
    readPluginFile: unused,
    createNote: unused,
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
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    dispose() {},
  }
  return [client, vault]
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

function note(path: string): OpenedNote {
  return { path, name: path.replace(/\.typ$/, ""), text: "" }
}

/** The layout a user left Ideas and Plan in, with Work split off beside them. */
function leftBehind(): LayoutState {
  let state = initialLayout(TOOLS)
  state = layout(state, {
    type: "openNote",
    note: note("Ideas.typ"),
    keep: true,
  })
  state = layout(state, {
    type: "openNote",
    note: note("Plan.typ"),
    keep: true,
  })
  state = layout(state, {
    type: "activateTab",
    panelId: state.main.panels[0].id,
    tabId: "Ideas.typ",
  })
  state = layout(state, { type: "splitPanel" })
  return layout(state, { type: "openNote", note: note("Work.typ"), keep: true })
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

/** Makes "Fresh" while the engine is not ready, so its editor waits. */
async function makeNote() {
  const user = userEvent.setup()
  const [client] = fakeClient()
  client.createNote = async (_folder, name) => {
    await client.writeNote(`${name}.typ`, "")
    return `${name}.typ`
  }
  const waiting: (() => void)[] = []
  const engine = fakeEngine()
  engine.configure = () => new Promise((resolve) => waiting.push(resolve))
  render(<App client={client} engine={engine} pickVault={picks()} />)
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  await user.click(await screen.findByRole("button", { name: "New file" }))
  await user.click(await screen.findByRole("menuitem", { name: "Typst note" }))
  await user.type(
    screen.getByRole("textbox", { name: "Typst note name" }),
    "Fresh{Enter}",
  )
  await screen.findByRole("treeitem", { name: "Fresh" })
  return {
    user,
    showEditor: () => act(async () => waiting.forEach((ready) => ready())),
  }
}

describe("restoring the layout per vault", () => {
  it("offers a profile when restoring moves the permanent file tree", async () => {
    const user = userEvent.setup()
    const saved = JSON.stringify({
      version: 1,
      main: { panels: [] },
      sidebars: {
        right: {
          collapsed: false,
          panels: [
            { tabs: [{ type: "tool", toolId: "files", permanent: true }] },
          ],
        },
      },
    })
    const [client] = fakeClient(saved)
    client.hasSettings = async () => false
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    expect(
      await screen.findByRole("dialog", { name: "Choose a profile" }),
    ).toBeTruthy()
  })

  it("offers the profile by the time the vault can be used, never later over the user's work", async () => {
    const user = userEvent.setup()
    const [client] = fakeClient(serializeLayout(leftBehind()))
    // The first answer comes while the vault opens; any later one is slow.
    let asked = 0
    let answerLate: (() => void) | undefined
    client.hasSettings = () => {
      asked += 1
      if (asked === 1) return Promise.resolve(false)
      return new Promise((resolve) => {
        answerLate = () => resolve(false)
      })
    }
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    // Everything but the dialog is hidden from the accessibility tree by it.
    await screen.findByText("Notes")
    await vi.waitFor(() =>
      expect(document.querySelector("[data-shell][inert]")).toBeNull(),
    )
    const dialog = screen.getByRole("dialog", { name: "Choose a profile" })
    await user.click(
      within(dialog).getByRole("button", { name: "Close Choose a profile" }),
    )
    await act(async () => answerLate?.())
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })

  describe("a note made in the file tree", () => {
    it("is ready to be written in", async () => {
      const { showEditor } = await makeNote()
      await showEditor()
      await vi.waitFor(() =>
        expect(
          document.activeElement
            ?.closest("article")
            ?.getAttribute("aria-label"),
        ).toBe("Fresh"),
      )
    })

    it("does not take the focus from a name being typed", async () => {
      const { user, showEditor } = await makeNote()
      await user.click(screen.getByRole("button", { name: "Rename Fresh" }))
      const field = screen.getByRole("textbox", { name: "New name for Fresh" })
      await user.type(field, "er")
      await showEditor()
      await vi.waitFor(() =>
        expect(document.querySelector(".cm-content")).not.toBeNull(),
      )
      expect(document.activeElement).toBe(field)
    })
  })

  it("keeps the workspace unavailable until a delayed layout is restored", async () => {
    const user = userEvent.setup()
    const [client, vault] = fakeClient(serializeLayout(leftBehind()))
    let finish!: (text: string | null) => void
    client.readLayout = () =>
      new Promise((resolve) => {
        finish = resolve
      })
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    await vi.waitFor(() => expect(finish).toBeDefined())
    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull()
    expect(document.querySelector("[inert]")).not.toBeNull()
    await user.keyboard("{Control>}p{/Control}")
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(vault.layoutWrites).toEqual([])

    await act(async () => finish(vault.layout))
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    expect(document.querySelector("[inert]")).toBeNull()
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan"])
    await user.click(screen.getByRole("tab", { name: "Plan" }))
    await vi.waitFor(() => expect(vault.layoutWrites.length).toBeGreaterThan(0))
  })

  it("waits for the next vault's layout after saving the previous vault", async () => {
    const user = userEvent.setup()
    const [client, vault] = fakeClient(null)
    let finish!: (text: string | null) => void
    let finishWrite!: () => void
    const write = client.writeLayout
    client.writeLayout = async (text) => {
      await new Promise<void>((resolve) => {
        finishWrite = resolve
      })
      await write(text)
    }
    let reads = 0
    client.readLayout = () =>
      ++reads === 1
        ? Promise.resolve(null)
        : new Promise((resolve) => {
            finish = resolve
          })
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Switch vault" }))
    await vi.waitFor(() => expect(finishWrite).toBeDefined())
    expect(screen.queryByRole("button", { name: "Open folder…" })).toBeNull()
    await act(async () => finishWrite())
    await screen.findByRole("button", { name: "Open folder…" })
    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    await vi.waitFor(() => expect(finish).toBeDefined())
    expect(vault.layoutWrites).toHaveLength(1)
    expect(vault.layout).toContain("Ideas.typ")
    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull()
    await act(async () => finish(serializeLayout(leftBehind())))
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan"])
  })

  it("brings back the panels and tabs a vault was left with", async () => {
    const user = userEvent.setup()
    const [client] = fakeClient(serializeLayout(leftBehind()))
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)

    await vi.waitFor(() => expect(panels()).toHaveLength(2))
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan"])
    expect(tabNames(panels()[1])).toEqual(["Work"])
    expect(
      within(panels()[0])
        .getByRole("tab", { name: "Ideas" })
        .getAttribute("aria-selected"),
    ).toBe("true")
  })

  it("drops tabs whose file no longer exists, without an error", async () => {
    const user = userEvent.setup()
    let state = leftBehind()
    state = layout(state, {
      type: "openNote",
      note: note("Gone.typ"),
      keep: true,
    })
    const [client] = fakeClient(serializeLayout(state))
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)

    await vi.waitFor(() => expect(panels()).toHaveLength(2))
    expect(tabNames(panels()[1])).toEqual(["Work"])
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("starts a vault with no layout file on the default layout, and writes nothing until it changes", async () => {
    const user = userEvent.setup()
    const [client, vault] = fakeClient(null)
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["New tab"])
    expect(screen.getByRole("tab", { name: "Backlinks" })).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(vault.layoutWrites).toEqual([])
  })

  it("saves layout changes to the layout file and never rewrites the settings", async () => {
    const user = userEvent.setup()
    const [client, vault] = fakeClient(null)
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await splitPanel(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Plan" }))

    // The panel may be saved before the note is open in it.
    await vi.waitFor(() => expect(vault.layout).toContain("Plan.typ"), {
      timeout: 3000,
    })
    const saved = JSON.parse(vault.layout ?? "{}")
    expect(
      saved.main.panels.map((panel: { tabs: { path: string }[] }) =>
        panel.tabs.map((tab) => tab.path),
      ),
    ).toEqual([["Ideas.typ"], ["Plan.typ"]])
    expect(vault.settingsWrites).toBe(0)
  })

  it("saves a change made just before switching vault into the vault it was made in", async () => {
    const user = userEvent.setup()
    const [client, vault] = fakeClient(null)
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)

    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Switch vault" }))
    await screen.findByRole("button", { name: "Open folder…" })

    await vi.waitFor(() => expect(vault.layoutWrites).toHaveLength(1))
    expect(vault.layout).toContain("Ideas.typ")
    // The vault picker is back on the default layout.
    await openVault(user)
    await vi.waitFor(() => expect(tabNames(panels()[0])).toEqual(["Ideas"]))
  })
})
