import type {
  Client,
  Trash,
  TreeNode,
  VaultDelta,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import { act, cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image"],
}

const trashed: Trash = { system: false, entries: [] }

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

/**
 * A fake vault core with the watcher's subscription (issue #60): tests
 * edit its in-memory notes and fire the index deltas the watcher would
 * have emitted.
 */
function fakeClient(): {
  client: Client
  write: (path: string, text: string) => void
  remove: (path: string) => void
  changed: (delta: VaultDelta) => Promise<void>
} {
  const open: Record<string, string> = {
    "Ideas.typ": "= Ideas\n",
    "Plan.typ": "= Plan\n",
  }
  const watchers = new Set<(delta: VaultDelta) => void>()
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
    watchVault(onDelta) {
      watchers.add(onDelta)
      return () => {
        watchers.delete(onDelta)
      }
    },
    dispose() {},
  }
  return {
    client,
    write(path, text) {
      open[path] = text
    },
    remove(path) {
      delete open[path]
    },
    async changed(delta) {
      // The refresh the delta triggers is async; act drains it.
      await act(async () => {
        for (const watch of watchers) watch(delta)
      })
    },
  }
}

/** Opens the vault the picker offers, so the sidebar shows its tree. */
async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

describe("changes from outside Rocky", () => {
  it("shows a note added outside in the tree", async () => {
    const { client, write, changed } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    write("New.typ", "= New\n")
    await changed({ added: ["New.typ"], removed: [], changed: [] })

    expect(await screen.findByRole("button", { name: "New" })).toBeTruthy()
  })

  it("closes the tab of a note deleted outside", async () => {
    const { client, remove, changed } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    expect(screen.getByRole("tab", { name: "Ideas" })).toBeTruthy()

    remove("Ideas.typ")
    await changed({ added: [], removed: ["Ideas.typ"], changed: [] })

    expect(await screen.findByRole("tab", { name: "New tab" })).toBeTruthy()
    expect(screen.queryByRole("tab", { name: "Ideas" })).toBeNull()
  })
})
