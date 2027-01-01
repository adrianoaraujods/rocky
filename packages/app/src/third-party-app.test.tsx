import type {
  Client,
  PluginFolder,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

const declarative = JSON.stringify({
  id: "nfo",
  name: "NFO files",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "declarative",
  permissions: ["vault:read"],
  contributes: {
    documentTypes: [
      {
        id: "nfo",
        name: "NFO",
        extensions: [".nfo"],
        note: false,
        view: "code",
      },
    ],
    commands: [{ id: "nfo.find", title: "Find an NFO", runs: "quick-open" }],
  },
})

const sandboxed = JSON.stringify({
  id: "board",
  name: "Board",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "sandboxed-ui",
  permissions: ["vault:read"],
  contributes: {
    documentTypes: [],
    tools: [
      { id: "board", name: "Board", defaultEdge: "right", view: "frame" },
    ],
  },
})

const FOLDERS: PluginFolder[] = [
  { id: "board", manifest: sandboxed },
  { id: "nfo", manifest: declarative },
]

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

function fakeClient(start: Partial<WorkspaceSettings>) {
  let current: WorkspaceSettings = {
    ignore: [],
    noteNameCollisions: "warn",
    linkTarget: "shortest",
    doubleBracket: false,
    snippets: [],
    enabledPlugins: ["image", "code"],
    allowThirdPartyPlugins: false,
    ...start,
  }
  const client: Client = {
    async openVault() {},
    async tree() {
      return {
        name: "",
        path: "",
        kind: "folder",
        children: [
          {
            name: "readme.nfo",
            path: "readme.nfo",
            kind: "file",
            children: [],
          },
        ],
      }
    },
    async readFile(path) {
      return path === "readme.nfo" ? new TextEncoder().encode("hello") : null
    },
    // The core lists nothing until the vault allows third-party plugins.
    async listPlugins() {
      return current.allowThirdPartyPlugins ? FOLDERS : []
    },
    async readPluginFile(_id, path) {
      return path === "index.html" ? "<html><body>board</body></html>" : null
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
      return { system: false, entries: [] }
    },
    restore: unused,
    readNote: unused,
    writeNote: unused,
    writeFile: unused,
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
    watchVault: () => () => {},
    dispose() {},
  }
  return { client, settings: () => current }
}

const picks = (): (() => Promise<VaultRef>) => async () => ({
  kind: "folder",
  path: "/home/me/Notes",
})

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

async function openPluginsTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Workspace settings" }))
  await user.click(await screen.findByRole("tab", { name: "Plugins" }))
}

describe("third-party plugins in the app (ADR-0029)", () => {
  it("loads nothing from the vault's plugins until the vault allows them", async () => {
    const { client } = fakeClient({
      enabledPlugins: ["image", "code", "nfo", "board"],
    })
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    expect(screen.queryByTitle("Board")).toBeNull()
    expect(screen.queryByRole("tab", { name: "Board" })).toBeNull()
    expect(screen.queryByRole("button", { name: "readme.nfo" })).toBeNull()
    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("button", { name: /Quick open/ })
    expect(screen.queryByRole("button", { name: /Find an NFO/ })).toBeNull()
  })

  it("runs the plugins the vault allows and has turned on, and no others", async () => {
    const { client } = fakeClient({
      allowThirdPartyPlugins: true,
      enabledPlugins: ["image", "code", "nfo"],
    })
    const user = userEvent.setup()
    const { container } = render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    // Declarative: an extension mapped to the code view, and a command.
    await user.click(await screen.findByRole("button", { name: "readme.nfo" }))
    await waitFor(() =>
      expect(container.querySelector(".cm-editor")).not.toBeNull(),
    )
    await user.keyboard("{Control>}p{/Control}")
    expect(
      await screen.findByRole("button", { name: /Find an NFO/ }),
    ).toBeTruthy()
    await user.keyboard("{Escape}")
    // The sandboxed-ui plugin is on the list but off, so it has no tab.
    expect(screen.queryByRole("tab", { name: "Board" })).toBeNull()
  })

  it("shows a sandboxed-ui plugin's tool in a frame once it is turned on", async () => {
    const { client, settings } = fakeClient({ allowThirdPartyPlugins: false })
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await openPluginsTab(user)
    await user.click(
      screen.getByRole("switch", { name: "Allow third-party plugins" }),
    )
    const board = await screen.findByRole("switch", { name: "Board" })
    expect((board as HTMLInputElement).checked).toBe(false)
    // Its tier and permissions are on show before it is turned on.
    expect(screen.getByText(/Tier: sandboxed-ui.*vault:read$/)).toBeTruthy()
    await user.click(board)
    await user.keyboard("{Escape}")

    const tab = await screen.findByRole("tab", { name: "Board" })
    expect(tab.closest("[data-edge]")?.getAttribute("data-edge")).toBe("right")
    const frame = await screen.findByTitle("Board")
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(settings().enabledPlugins).toContain("board")

    // Taking the vault's leave away removes the plugin's tab at once.
    await openPluginsTab(user)
    await user.click(
      screen.getByRole("switch", { name: "Allow third-party plugins" }),
    )
    await user.keyboard("{Escape}")
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Board" })).toBeNull(),
    )
    expect(screen.queryByTitle("Board")).toBeNull()
  })
})
