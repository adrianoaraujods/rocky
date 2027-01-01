import { EditorView } from "@codemirror/view"
import type {
  Client,
  Trash,
  TreeNode,
  VaultDelta,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"
import { openInNewTab } from "./test-tools.ts"

afterEach(cleanup)

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image", "code"],
}

const trashed: Trash = { system: false, entries: [] }

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

const NOTE = "/*---\ntitle: Ideas\n---*/\n= Ideas\n"

/** A vault of one note, a Rust file and a text file, with the watcher. */
function fakeClient() {
  const files: Record<string, string> = {
    "Ideas.typ": NOTE,
    "main.rs": "fn main() {}\n",
    "todo.txt": "buy milk\n",
  }
  const writes: { path: string; text: string }[] = []
  const watchers = new Set<(delta: VaultDelta) => void>()
  let current = settings
  const client: Client = {
    async openVault() {},
    async tree() {
      const children: TreeNode[] = Object.keys(files).map((path) => ({
        name: path,
        path,
        kind: path.endsWith(".typ") ? "note" : "file",
        children: [],
      }))
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote(path) {
      return files[path] ?? ""
    },
    async writeNote(path, text) {
      files[path] = text
    },
    async readFile(path) {
      const text = files[path]
      return text === undefined ? null : new TextEncoder().encode(text)
    },
    async listPlugins() {
      return []
    },
    async readPluginFile() {
      return null
    },
    async writeFile(path, text) {
      files[path] = text
      writes.push({ path, text })
    },
    async recentVaults() {
      return []
    },
    async hasSettings() {
      return true
    },
    async readSettings() {
      return current
    },
    async writeSettings(next) {
      current = next
    },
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
    dependents: async () => [],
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
    files,
    writes,
    async changed(delta: VaultDelta) {
      await act(async () => {
        for (const watch of watchers) watch(delta)
      })
    },
  }
}

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

function editorViews(): EditorView[] {
  return [...document.querySelectorAll<HTMLElement>(".cm-editor")].flatMap(
    (dom) => EditorView.findFromDOM(dom) ?? [],
  )
}

async function editorText(): Promise<string> {
  await waitFor(() => expect(editorViews()).toHaveLength(1))
  return editorViews()[0].state.doc.toString()
}

describe("the Code plugin in the app", () => {
  it("opens a code file in an editor tab and saves edits to the file", async () => {
    const { client, writes } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "main.rs" }))

    expect(screen.getByRole("tab", { name: "main.rs" })).toBeTruthy()
    await waitFor(async () => expect(await editorText()).toBe("fn main() {}\n"))
    const view = editorViews()[0]
    act(() => {
      view.dispatch({ changes: { from: 0, insert: "// entry\n" } })
    })

    await waitFor(
      () =>
        expect(writes).toEqual([
          { path: "main.rs", text: "// entry\nfn main() {}\n" },
        ]),
      { timeout: 2000 },
    )
  })

  it("reloads an open file that changed outside Rocky", async () => {
    const { client, files, changed } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "todo.txt" }))
    expect(await editorText()).toBe("buy milk\n")

    files["todo.txt"] = "buy milk\nand eggs\n"
    await changed({ added: [], removed: [], changed: ["todo.txt"] })

    await waitFor(async () =>
      expect(await editorText()).toBe("buy milk\nand eggs\n"),
    )
  })

  it("closes the editor tab of a file deleted outside", async () => {
    const { client, files, changed } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "todo.txt" }))
    await editorText()

    delete files["todo.txt"]
    await changed({ added: [], removed: ["todo.txt"], changed: [] })

    expect(screen.queryByRole("tab", { name: "todo.txt" })).toBeNull()
  })

  it("closes editor tabs when the plugin is turned off", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "main.rs" }))
    await editorText()

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))
    await user.click(
      screen.getByRole("switch", { name: "Code and plain text" }),
    )
    await user.keyboard("{Escape}")

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "main.rs" })).toBeNull(),
    )
  })

  it("opens the active note as raw source from the command palette, header included, and saves edits to the note's file", async () => {
    const { client, files, writes } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await openInNewTab(user, screen.getByRole("button", { name: "Ideas" }))
    await user.keyboard("{Control>}p{/Control}")
    await user.click(
      await screen.findByRole("button", { name: /Open note as source/ }),
    )

    expect(await screen.findByRole("tab", { name: "Ideas.typ" })).toBeTruthy()
    expect(screen.getByRole("tab", { name: "Ideas" })).toBeTruthy()
    expect(await editorText()).toBe(NOTE)
    act(() => {
      editorViews()[0].dispatch({
        changes: { from: editorViews()[0].state.doc.length, insert: "More.\n" },
      })
    })

    await waitFor(() => expect(files["Ideas.typ"]).toBe(`${NOTE}More.\n`), {
      timeout: 2000,
    })
    expect(writes.at(-1)?.path).toBe("Ideas.typ")
  })

  it("offers Open note as source only while a note is showing", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "main.rs" }))
    await user.keyboard("{Control>}p{/Control}")

    const entry = await screen.findByRole("button", {
      name: /Open note as source/,
    })
    expect((entry as HTMLButtonElement).disabled).toBe(true)
  })
})
