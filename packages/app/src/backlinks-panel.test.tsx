// Added by Rocky (not from Typbase).
//
// The backlinks tool (issue #65): the sidebar tab listing the notes that
// link to the focused one, opening the note on click.

import type {
  Client,
  SheetBacklink,
  TreeNode,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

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

function picks(): () => Promise<{ kind: "folder"; path: string }> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

/** The notes linking to each note, as the vault's index sees them. */
const backlinkIndex: Record<string, string[]> = {
  "Ideas.typ": ["Plan.typ"],
}

/** The cells linking to each note, as the vault's index sees them. */
const sheetBacklinkIndex: Record<string, SheetBacklink[]> = {
  "Ideas.typ": [
    { path: "Money/Costs.xlsx", sheet: "My sheet", cell: "B4" },
    { path: "Costs.csv", sheet: null, cell: "A1" },
  ],
}

/** The notes using each note, as the vault's index sees them (issue #68). */
const usedByIndex: Record<string, string[]> = {
  "Plan.typ": ["Work.typ"],
}

/** A client over one in-memory vault; only the focused note's links matter,
 * and `backlinkIndex` and `usedByIndex` answer them. */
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
      return { system: false, entries: [] }
    },
    async restore(path) {
      return path
    },
    async createNote(folder, name) {
      const path = folder ? `${folder}/${name}.typ` : `${name}.typ`
      open[path] = ""
      return path
    },
    search: unused,
    pendingText: async () => [],
    contentHash: async () => "hash",
    setText: async () => undefined,
    clearText: async () => undefined,
    async backlinks(path) {
      return backlinkIndex[path] ?? []
    },
    async sheetBacklinks(path) {
      return sheetBacklinkIndex[path] ?? []
    },
    unreadLinks: async () => [],
    unreadable: async () => [],
    async usedBy(path) {
      return usedByIndex[path] ?? []
    },
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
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
    dependents: unused,
    readFile: unused,
    writeFile: unused,
    listPlugins: async () => [],
    readPluginFile: unused,
    dispose() {},
  }
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

/** Opens the vault so the sidebar shows its tree. */
async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

/** Opens the note `name` from the vault's file tree. */
async function openNote(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(screen.getByRole("button", { name }))
}

/** The tool rail's tabs. */
function rail(): HTMLElement {
  return screen.getByRole("tablist", { name: "Tools" })
}

describe("the backlinks tool", () => {
  it("is a tab in the sidebar's tool rail, beside Files", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    expect(
      within(rail())
        .getByRole("tab", { name: "Backlinks" })
        .getAttribute("aria-selected"),
    ).toBe("false")
    expect(within(rail()).getByRole("tab", { name: "Files" })).toBeTruthy()
  })

  it("lists the notes linking to the focused note, and opens one on click", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Ideas")

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    const listed = await screen.findByRole("button", { name: "Plan" })
    expect(listed.getAttribute("title")).toBe("Plan.typ")

    await user.click(listed)
    // The linked note opens as a tab, as following a link does.
    expect(await screen.findByRole("tab", { name: "Plan" })).toBeTruthy()
  })

  it("says so when no note links to the focused one", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Work")

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    expect(await screen.findByText("No notes link here.")).toBeTruthy()
    expect(await screen.findByText("No notes use this note.")).toBeTruthy()
  })

  it("lists the notes using the focused note under 'Used by', and opens one on click", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Plan")

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    expect(await screen.findByRole("heading", { name: "Used by" })).toBeTruthy()
    const listed = await screen.findByRole("button", { name: "Work" })
    expect(listed.getAttribute("title")).toBe("Work.typ")

    await user.click(listed)
    // The using note opens as a tab, as following a link does.
    expect(await screen.findByRole("tab", { name: "Work" })).toBeTruthy()
  })

  it("lists the cells of spreadsheets that link to the focused note", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Ideas")

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    const list = await screen.findByRole("list", { name: "Links here" })
    const rows = within(list).getAllByRole("button")
    expect(rows.map((row) => row.getAttribute("title"))).toEqual([
      "Plan.typ",
      "Money/Costs.xlsx: My sheet B4",
      "Costs.csv: A1",
    ])
    expect(
      within(list).getByRole("button", { name: "Costs.xlsx My sheet B4" }),
    ).toBeTruthy()
  })

  it("asks for a note when none is open", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    expect(
      await screen.findByText("Open a note to see the notes that link to it."),
    ).toBeTruthy()
  })

  it("follows the focused note: another note's backlinks are not shown", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Ideas")
    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))
    await screen.findByRole("button", { name: "Plan" })

    // Focusing another note shows its own (empty) backlinks. With the
    // Backlinks tool showing, the file tree is hidden, so switching back
    // to Files comes first — as it would in use.
    await user.click(within(rail()).getByRole("tab", { name: "Files" }))
    await openNote(user, "Work")
    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))
    expect(await screen.findByText("No notes link here.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Plan" })).toBeNull()
  })
})
