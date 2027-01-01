import type { Client, TreeNode } from "@rocky/client"
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function unused(): Promise<never> {
  throw new Error("not used by the browser vault export")
}

/** A client over one in-memory browser vault that can export it as a zip. */
function fakeClient(): Client & { exports: number } {
  const client: Client & { exports: number } = {
    exports: 0,
    async openVault() {},
    async tree() {
      const children: TreeNode[] = [
        { name: "Ideas.typ", path: "Ideas.typ", kind: "note", children: [] },
      ]
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote() {
      return ""
    },
    async writeNote() {},
    async recentVaults() {
      return []
    },
    async exportVault() {
      client.exports += 1
      return new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    },
    // The export journey never creates, renames, or reads properties.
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
    hasSettings: unused,
    readSettings: unused,
    writeSettings: unused,
    listSnippets: unused,
    readLayout: unused,
    writeLayout: unused,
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
    trashed: unused,
    restore: unused,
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
  return client
}

function sidebar() {
  return screen.getByRole("navigation", { name: "Vault" })
}

describe("a browser vault warns and offers an export", () => {
  it("warns that the files live inside this browser", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} />)

    await user.click(screen.getByRole("button", { name: "Open browser vault" }))

    expect(
      await screen.findByRole("heading", { name: "My vault" }),
    ).toBeTruthy()
    expect(within(sidebar()).getByText(/live inside this browser/)).toBeTruthy()
  })

  it("downloads the vault as a zip named after the vault", async () => {
    const user = userEvent.setup()
    const client = fakeClient()
    // jsdom has no download machinery: record what the app would save.
    const blobs: Blob[] = []
    URL.createObjectURL = ((blob: Blob) => {
      blobs.push(blob)
      return `blob:rocky-${blobs.length}`
    }) as typeof URL.createObjectURL
    URL.revokeObjectURL = vi.fn<() => void>() as typeof URL.revokeObjectURL
    const downloads: string[] = []
    vi.spyOn<HTMLAnchorElement, "click">(
      HTMLAnchorElement.prototype,
      "click",
    ).mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download)
    })
    render(<App client={client} />)

    await user.click(screen.getByRole("button", { name: "Open browser vault" }))
    await screen.findByRole("heading", { name: "My vault" })
    await user.click(screen.getByRole("button", { name: "Export vault" }))

    await waitFor(() => expect(client.exports).toBe(1))
    expect(downloads).toEqual(["My vault.zip"])
    expect(blobs).toHaveLength(1)
    expect(blobs[0].type).toBe("application/zip")
  })
})
