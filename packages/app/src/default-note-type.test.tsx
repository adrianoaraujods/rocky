import type {
  Client,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

const base: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image", "code", "markdown"],
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

/** A vault with one folder; `createNote` records its arguments. */
function fakeClient(initial: WorkspaceSettings) {
  let current = initial
  const files: Record<string, string> = {}
  const created: { folder: string; name: string; documentType?: string }[] = []
  const saved: WorkspaceSettings[] = []
  const extension = (documentType?: string) =>
    (documentType ?? current.defaultNoteType ?? "typst") === "markdown"
      ? ".md"
      : ".typ"
  const client: Client = {
    async openVault() {},
    async tree() {
      const notes: TreeNode[] = Object.keys(files).map((path) => ({
        name: path,
        path,
        kind: "note",
        children: [],
      }))
      return {
        name: "",
        path: "",
        kind: "folder",
        children: [
          { name: "Docs", path: "Docs", kind: "folder", children: [] },
          ...notes,
        ],
      }
    },
    async readNote(path) {
      return files[path] ?? ""
    },
    async writeNote(path, text) {
      files[path] = text
    },
    async listPlugins() {
      return []
    },
    async readPluginFile() {
      return null
    },
    async writeFile(path, text) {
      files[path] = text
    },
    async readFile(path) {
      const text = files[path]
      return text === undefined ? null : new TextEncoder().encode(text)
    },
    async createNote(folder, name, documentType) {
      created.push({ folder, name, documentType })
      const path = `${folder ? `${folder}/` : ""}${name}${extension(documentType)}`
      files[path] = ""
      return path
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
      saved.push(next)
    },
    async listSnippets() {
      return []
    },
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
    listNotes: async () => [],
    async readProperties() {
      return { properties: [], title: null, header: null, error: null }
    },
    readLayout: async () => null,
    writeLayout: unused,
    createFile: unused,
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
    writeFileBytes: unused,
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    trash: unused,
    trashed: async () => ({ system: false, entries: [] }),
    restore: unused,
    addClone: unused,
    removeClone: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: async () => [],
    writeProperties: unused,
    search: unused,
    pendingText: async () => [],
    contentHash: async () => "hash",
    setText: async () => undefined,
    clearText: async () => undefined,
    backlinks: async () => [],
    sheetBacklinks: async () => [],
    unreadLinks: async () => [],
    unreadable: async () => [],
    usedBy: async () => [],
    dependents: async () => [],
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    dispose() {},
  }
  return { client, created, saved }
}

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

async function runCommand(
  user: ReturnType<typeof userEvent.setup>,
  title: RegExp,
) {
  await user.keyboard("{Control>}p{/Control}")
  await user.click(await screen.findByRole("button", { name: title }))
}

/** What the tree's New file button offers. */
async function newFileMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "New file" }))
  return (await screen.findAllByRole("menuitem")).map(
    (item) => item.textContent,
  )
}

describe("the default note type and New Typst/Markdown note (issue #98)", () => {
  it("New note creates a note of the vault's default type", async () => {
    const { client, created } = fakeClient({
      ...base,
      defaultNoteType: "markdown",
    })
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await runCommand(user, /New note/)
    await user.type(await screen.findByLabelText("Note name"), "Ideas{Enter}")

    await waitFor(() =>
      expect(created).toEqual([
        { folder: "", name: "Ideas", documentType: undefined },
      ]),
    )
    // It opens in the Markdown note editor, not the Typst one.
    expect(await screen.findByRole("tab", { name: "Ideas.md" })).toBeTruthy()
  })

  it("New Markdown note and New Typst note ignore the default, from the palette", async () => {
    const { client, created } = fakeClient(base)
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await runCommand(user, /New Markdown note/)
    await user.type(
      await screen.findByLabelText("Markdown note name"),
      "Plan{Enter}",
    )
    await waitFor(() => expect(created).toHaveLength(1))
    expect(await screen.findByRole("tab", { name: "Plan.md" })).toBeTruthy()

    await runCommand(user, /New Typst note/)
    await user.type(
      await screen.findByLabelText("Typst note name"),
      "Memo{Enter}",
    )
    await waitFor(() => expect(created).toHaveLength(2))
    expect(created).toEqual([
      { folder: "", name: "Plan", documentType: "markdown" },
      { folder: "", name: "Memo", documentType: "typst" },
    ])
  })

  it("New file offers Markdown and Typst notes, the default first, in the selected folder", async () => {
    const { client, created } = fakeClient(base)
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await user.click(await screen.findByRole("button", { name: "Docs" }))
    expect(await newFileMenu(user)).toEqual(["Typst note", "Markdown note"])
    expect(screen.getByRole("group", { name: "New file in Docs" })).toBeTruthy()
    await user.click(screen.getByRole("menuitem", { name: "Markdown note" }))
    await user.type(
      await screen.findByLabelText("Markdown note name"),
      "Spec{Enter}",
    )

    await waitFor(() =>
      expect(created).toEqual([
        { folder: "Docs", name: "Spec", documentType: "markdown" },
      ]),
    )
  })

  it("with the Markdown plugin off, Typst is the only type: no type commands, nothing else in New file, no setting", async () => {
    const { client } = fakeClient({
      ...base,
      enabledPlugins: ["image", "code"],
      defaultNoteType: "markdown",
    })
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    expect(await newFileMenu(user)).toEqual(["Typst note"])
    await user.keyboard("{Escape}")
    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("button", { name: /Quick open/ })
    expect(screen.getByRole("button", { name: /New note/ })).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: /New Markdown note/ }),
    ).toBeNull()
    await user.keyboard("{Escape}")
    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await screen.findByRole("tab", { name: "General" })
    expect(screen.queryByText("Default note type")).toBeNull()
  })

  it("a workspace setting picks the default note type", async () => {
    const { client, saved } = fakeClient(base)
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    const typst = (await screen.findByLabelText("Typst")) as HTMLInputElement
    expect(typst.checked).toBe(true)
    await user.click(screen.getByLabelText("Markdown"))

    await waitFor(() =>
      expect(saved.at(-1)).toMatchObject({ defaultNoteType: "markdown" }),
    )
    // New file follows it at once.
    await user.keyboard("{Escape}")
    expect(await newFileMenu(user)).toEqual(["Markdown note", "Typst note"])
  })
})
