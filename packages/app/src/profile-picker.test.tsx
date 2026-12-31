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

const defaults: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image", "code"],
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

/** A vault with one folder; `createNote` records its arguments. */
function fakeClient(initial: WorkspaceSettings, hasSaved: boolean) {
  let current = initial
  let stored = hasSaved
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
      return stored
    },
    async readSettings() {
      return current
    },
    async writeSettings(next) {
      current = next
      stored = true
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
    listPlugins: async () => [],
    readPluginFile: unused,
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
  // The profile dialog is modal, so the vault's heading is hidden from the
  // accessibility tree while it is open.
  expect(
    await screen.findByRole("heading", { name: "Notes", hidden: true }),
  ).toBeTruthy()
}

function open(hasSaved: boolean) {
  const fake = fakeClient(defaults, hasSaved)
  render(<App client={fake.client} pickVault={picks()} />)
  return { ...fake, user: userEvent.setup() }
}

describe("choosing a profile when a vault is first opened", () => {
  it("offers the profiles for a vault without settings", async () => {
    const { user } = open(false)
    await openVault(user)

    const dialog = await screen.findByRole("dialog", {
      name: "Choose a profile",
    })
    expect(dialog.textContent).toContain("Writing")
    expect(dialog.textContent).toContain("Developing with agents")
  })

  it("does not offer them for a vault that has settings", async () => {
    const { user } = open(true)
    await openVault(user)

    expect(
      screen.queryByRole("dialog", { name: "Choose a profile" }),
    ).toBeNull()
  })

  it("developing with agents writes Markdown on and as the default note type", async () => {
    const { user, saved } = open(false)
    await openVault(user)

    await user.click(
      await screen.findByRole("button", { name: /Developing with agents/ }),
    )

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({
      defaultNoteType: "markdown",
      enabledPlugins: [
        "image",
        "code",
        "pdf",
        "templates",
        "markdown",
        "terminal",
      ],
    })
    expect(
      screen.queryByRole("dialog", { name: "Choose a profile" }),
    ).toBeNull()
    await user.click(await screen.findByRole("button", { name: "New file" }))
    expect(
      await screen.findByRole("menuitem", { name: "Markdown note" }),
    ).toBeTruthy()
  })

  it("writing keeps the defaults and writes them", async () => {
    const { user, saved } = open(false)
    await openVault(user)

    await user.click(await screen.findByRole("button", { name: /Writing/ }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({
      defaultNoteType: "typst",
      enabledPlugins: ["image", "code", "pdf", "templates"],
    })
  })

  it("closing the dialog keeps the settings as they are and does not ask again", async () => {
    const { user, saved } = open(false)
    await openVault(user)

    await user.click(
      await screen.findByRole("button", { name: "Close Choose a profile" }),
    )

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toEqual(defaults)
    expect(
      screen.queryByRole("dialog", { name: "Choose a profile" }),
    ).toBeNull()
  })

  it("records no trace of the profile in the written settings", async () => {
    const { user, saved } = open(false)
    await openVault(user)
    await user.click(
      await screen.findByRole("button", { name: /Developing with agents/ }),
    )

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(Object.keys(saved[0] ?? {}).toSorted()).toEqual(
      [...Object.keys(defaults), "defaultNoteType"].toSorted(),
    )
  })

  it("starts on the first profile and can be skipped in plain sight", async () => {
    const { user, saved } = open(false)
    await openVault(user)
    const writing = await screen.findByRole("button", { name: /Writing/ })
    await waitFor(() => expect(document.activeElement).toBe(writing))

    await user.click(
      screen.getByRole("button", { name: "Skip and keep the defaults" }),
    )
    await waitFor(() => expect(saved).toEqual([defaults]))
  })
})
