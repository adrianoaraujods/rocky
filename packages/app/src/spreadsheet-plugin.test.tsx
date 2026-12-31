import {
  type Client,
  ClientError,
  type TreeNode,
  type VaultRef,
  type WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"
import { BUILT_IN_PLUGINS, DEFAULT_ENABLED_PLUGINS } from "./plugins.ts"

afterEach(cleanup)

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

const file = (path: string): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "file",
  children: [],
})

const folder = (path: string, children: TreeNode[]): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "folder",
  children,
})

const SHEET = "a,b\n1,2\n"

function fakeClient(
  options: {
    enabledPlugins?: string[]
    files?: string[]
    taken?: string[]
  } = {},
) {
  const settings: WorkspaceSettings = {
    ignore: [],
    noteNameCollisions: "warn",
    linkTarget: "shortest",
    doubleBracket: false,
    snippets: [],
    enabledPlugins: options.enabledPlugins ?? ["image", "code", "spreadsheet"],
    allowThirdPartyPlugins: false,
  }
  const paths = new Set(
    options.files ?? ["Sheets/Budget.xlsx", "Sheets/data.csv"],
  )
  const created: { folder: string; name: string; text: string }[] = []
  const tree = (): TreeNode =>
    folder("", [
      folder("Sheets", [...paths].map(file)),
      ...(options.taken ?? []).map(file),
    ])
  const client: Client = {
    async openVault() {},
    async tree() {
      return tree()
    },
    async readFile(path) {
      return paths.has(path) ? new TextEncoder().encode(SHEET) : null
    },
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
    async createFile(folderPath, name, text) {
      const path = folderPath ? `${folderPath}/${name}` : name
      if (paths.has(path) || options.taken?.includes(path)) {
        throw new ClientError("AlreadyExists", `${path} already exists`)
      }
      created.push({ folder: folderPath, name, text })
      paths.add(path)
      return path
    },
    async listPlugins() {
      return []
    },
    async readPluginFile() {
      return null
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
    restore: unused,
    readNote: unused,
    writeNote: unused,
    writeFile: unused,
    writeFileBytes: unused,
    createNote: unused,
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
    watchVault: () => () => {},
    dispose() {},
  }
  return { client, created }
}

const picks = (): (() => Promise<VaultRef>) => async () => ({
  kind: "folder",
  path: "/home/me/Notes",
})

const framePages = {
  spreadsheet: async () => ({
    "index.html": "<html><body><p>the spreadsheet page</p></body></html>",
  }),
}

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
  // The folders start closed; a click on a disabled button does nothing.
  await user.click(screen.getByRole("button", { name: "Expand all" }))
}

function renderApp(client: Client) {
  const user = userEvent.setup()
  render(<App client={client} pickVault={picks()} framePages={framePages} />)
  return user
}

describe("the spreadsheet plugin's manifest", () => {
  const manifest = BUILT_IN_PLUGINS.find(
    (plugin) => plugin.id === "spreadsheet",
  )

  it("is a sandboxed-ui plugin that asks only to read and write the vault, and for the link picker", () => {
    expect(manifest?.tier).toBe("sandboxed-ui")
    expect(manifest?.permissions).toEqual([
      "vault:read",
      "vault:write",
      "link-picker",
    ])
    expect(manifest?.contributes.documentTypes).toEqual([
      expect.objectContaining({
        extensions: [".xlsx", ".csv"],
        note: false,
        view: "frame",
      }),
    ])
  })

  it("is off until a vault turns it on", () => {
    expect(DEFAULT_ENABLED_PLUGINS).not.toContain("spreadsheet")
  })
})

describe("spreadsheets in the app", () => {
  it("opens .xlsx and .csv files in the plugin's frame when the plugin is on", async () => {
    const { client } = fakeClient()
    const user = renderApp(client)
    await openVault(user)

    await user.click(await screen.findByRole("button", { name: "Budget.xlsx" }))
    const frame = (await screen.findByTitle(/Spreadsheet/)) as HTMLIFrameElement
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    await waitFor(() => expect(frame.srcdoc).toContain("the spreadsheet page"))

    await user.click(await screen.findByRole("button", { name: "data.csv" }))
    expect(await screen.findByRole("tab", { name: "data.csv" })).toBeTruthy()
  })

  it("does not claim spreadsheet files while the plugin is off", async () => {
    const { client } = fakeClient({ enabledPlugins: ["image", "code"] })
    const user = renderApp(client)
    await openVault(user)

    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Budget.xlsx" })).toBeNull()
    expect(screen.queryByTitle(/Spreadsheet/)).toBeNull()
    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("button", { name: /Quick open/ })
    expect(screen.queryByRole("button", { name: /New spreadsheet/ })).toBeNull()
  })

  it("makes a new spreadsheet at the vault root and opens it", async () => {
    const { client, created } = fakeClient({ files: [] })
    const user = renderApp(client)
    await openVault(user)

    await user.keyboard("{Control>}p{/Control}")
    await user.click(
      await screen.findByRole("button", { name: /New spreadsheet/ }),
    )
    await screen.findByRole("textbox", { name: "Spreadsheet name" })
    // An empty name is the one it suggests.
    await user.keyboard("{Enter}")

    await waitFor(() => expect(created).toHaveLength(1))
    // A whole workbook (a zip archive), whether its page opens or not.
    expect(created[0]).toEqual({
      folder: "",
      name: "Untitled.xlsx",
      text: expect.stringMatching(/^PK/),
    })
    expect(await screen.findByTitle(/Spreadsheet/)).toBeTruthy()
    expect(
      await screen.findByRole("tab", { name: "Untitled.xlsx" }),
    ).toBeTruthy()
  })

  it("makes the spreadsheet in the folder of the file in focus, under a free name", async () => {
    const { client, created } = fakeClient({
      files: ["Sheets/Untitled.xlsx", "Sheets/Budget.xlsx"],
    })
    const user = renderApp(client)
    await openVault(user)
    await user.click(await screen.findByRole("button", { name: "Budget.xlsx" }))
    await screen.findByTitle(/Spreadsheet/)

    await user.keyboard("{Control>}p{/Control}")
    await user.click(
      await screen.findByRole("button", { name: /New spreadsheet/ }),
    )
    await screen.findByRole("textbox", { name: "Spreadsheet name" })
    // An empty name is the one it suggests.
    await user.keyboard("{Enter}")

    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({
      folder: "Sheets",
      name: "Untitled 2.xlsx",
    })
  })
})
