import {
  type Client,
  ClientError,
  type TreeNode,
  type VaultRef,
  type WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import { FRAME_FLUSH_TIMEOUT_MS } from "./plugin-frame.tsx"
import { BUILT_IN_PLUGINS, DEFAULT_ENABLED_PLUGINS } from "./plugins.ts"

afterEach(cleanup)

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

const file = (path: string): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: path.endsWith(".excalidraw") ? "note" : "file",
  children: [],
})

const folder = (path: string, children: TreeNode[]): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "folder",
  children,
})

const DRAWING = JSON.stringify({
  type: "excalidraw",
  version: 2,
  elements: [],
  appState: {},
  files: {},
})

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
    enabledPlugins: options.enabledPlugins ?? ["image", "code", "excalidraw"],
    allowThirdPartyPlugins: false,
  }
  const paths = new Set(options.files ?? ["Sketches/Plan.excalidraw"])
  const created: { folder: string; name: string; documentType?: string }[] = []
  const tree = (): TreeNode =>
    folder("", [
      folder("Sketches", [...paths].map(file)),
      ...(options.taken ?? []).map(file),
    ])
  const client: Client = {
    async openVault() {},
    async tree() {
      return tree()
    },
    async readFile(path) {
      return paths.has(path) ? new TextEncoder().encode(DRAWING) : null
    },
    async createNote(folderPath, name, documentType) {
      const path = `${folderPath && `${folderPath}/`}${name}.excalidraw`
      if (paths.has(path) || options.taken?.includes(path)) {
        throw new ClientError("AlreadyExists", `${path} already exists`)
      }
      created.push({ folder: folderPath, name, documentType })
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
    createFile: unused,
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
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
  excalidraw: async () => ({
    "index.html": "<html><body><p>the drawing page</p></body></html>",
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

describe("the Excalidraw plugin's manifest", () => {
  const manifest = BUILT_IN_PLUGINS.find((plugin) => plugin.id === "excalidraw")

  it("is a sandboxed-ui plugin that asks only for the vault and the link picker", () => {
    expect(manifest?.tier).toBe("sandboxed-ui")
    expect(manifest?.permissions).toEqual([
      "vault:read",
      "vault:write",
      "link-picker",
    ])
    expect(manifest?.contributes.documentTypes).toEqual([
      expect.objectContaining({
        extensions: [".excalidraw"],
        note: true,
        view: "frame",
      }),
    ])
  })

  it("is off until a vault turns it on", () => {
    expect(DEFAULT_ENABLED_PLUGINS).not.toContain("excalidraw")
  })
})

describe("drawings in the app", () => {
  it("opens a .excalidraw file in the plugin's frame when the plugin is on", async () => {
    const { client } = fakeClient()
    const user = renderApp(client)
    await openVault(user)

    await user.click(await screen.findByRole("button", { name: "Plan" }))

    const frame = (await screen.findByTitle(/Excalidraw/)) as HTMLIFrameElement
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    await waitFor(() => expect(frame.srcdoc).toContain("the drawing page"))
  })

  it("does not claim .excalidraw files while the plugin is off", async () => {
    const { client } = fakeClient({ enabledPlugins: ["image", "code"] })
    const user = renderApp(client)
    await openVault(user)

    // The tree offers no way to open a file no plugin has a view for.
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Plan.excalidraw" })).toBeNull()
    expect(screen.queryByTitle(/Excalidraw/)).toBeNull()
    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("button", { name: /Quick open/ })
    expect(screen.queryByRole("button", { name: /New drawing/ })).toBeNull()
  })

  it("makes a new drawing at the vault root and opens it", async () => {
    const { client, created } = fakeClient({ files: [] })
    const user = renderApp(client)
    await openVault(user)

    await user.keyboard("{Control>}p{/Control}")
    await user.click(await screen.findByRole("button", { name: /New drawing/ }))
    await screen.findByRole("textbox", { name: "Drawing name" })
    // An empty name is the one it suggests.
    await user.keyboard("{Enter}")

    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({
      folder: "",
      name: "Untitled",
      documentType: "drawing",
    })
    expect(await screen.findByTitle(/Excalidraw/)).toBeTruthy()
    expect(
      await screen.findByRole("tab", { name: "Untitled.excalidraw" }),
    ).toBeTruthy()
  })

  it("makes the drawing in the folder of the file in focus, under a free name", async () => {
    const { client, created } = fakeClient({
      files: ["Sketches/Untitled.excalidraw", "Sketches/Plan.excalidraw"],
    })
    const user = renderApp(client)
    await openVault(user)
    await user.click(await screen.findByRole("button", { name: "Plan" }))
    await screen.findByTitle(/Excalidraw/)

    await user.keyboard("{Control>}p{/Control}")
    await user.click(await screen.findByRole("button", { name: /New drawing/ }))
    await screen.findByRole("textbox", { name: "Drawing name" })
    // An empty name is the one it suggests.
    await user.keyboard("{Enter}")

    await waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({
      folder: "Sketches",
      name: "Untitled 2",
    })
  })
})

async function openDrawing() {
  const { client } = fakeClient()
  const user = renderApp(client)
  await openVault(user)
  await user.click(await screen.findByRole("button", { name: "Plan" }))
  const frame = (await screen.findByTitle(/Excalidraw/)) as HTMLIFrameElement
  await waitFor(() => expect(frame.srcdoc).toContain("the drawing page"))
  const win = frame.contentWindow as Window
  const post = vi.spyOn(win, "postMessage")
  const say = (data: unknown) =>
    window.dispatchEvent(new MessageEvent("message", { data, source: win }))
  say({ rocky: 1, event: "ready" })
  say({ rocky: 1, event: "drawing.flushable" })
  const requestIds = () =>
    post.mock.calls
      .map(([message]) => message as { event?: string; requestId: string })
      .filter(({ event }) => event === "drawing.flush")
      .map((message) => message.requestId)
  const requestId = async () => {
    await waitFor(() => expect(requestIds()).not.toHaveLength(0))
    return requestIds()[0] as string
  }
  return { user, frame, say, requestId, requestIds }
}

const close = () =>
  screen.getByRole("button", { name: "Close Plan.excalidraw" })
const stillSaving = () =>
  screen.findByText("Plan.excalidraw is still being saved.", undefined, {
    timeout: FRAME_FLUSH_TIMEOUT_MS + 1500,
  })

describe("closing a drawing", () => {
  it("keeps the frame and its tab until the page has saved", async () => {
    const { user, frame, say, requestId } = await openDrawing()

    await user.click(
      screen.getByRole("button", { name: "Close Plan.excalidraw" }),
    )
    const id = await requestId()

    // Nothing is removed while the page's save is on its way.
    expect(screen.getByRole("tab", { name: "Plan.excalidraw" })).toBeTruthy()
    expect(frame.isConnected).toBe(true)

    say({ rocky: 1, event: "drawing.flushed", requestId: id })
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Plan.excalidraw" })).toBeNull(),
    )
    expect(frame.isConnected).toBe(false)
  })

  it("keeps a page that is still saving, and closes it once it has saved", async () => {
    const { user, frame, say, requestIds } = await openDrawing()
    await user.click(close())
    expect(await stillSaving()).toBeTruthy()
    expect(frame.isConnected).toBe(true)

    const [first] = requestIds()
    say({ rocky: 1, event: "drawing.flushed", requestId: first })
    await waitFor(() =>
      expect(screen.queryByText(/still being saved/i)).toBeNull(),
    )
    expect(frame.isConnected).toBe(true)

    await user.click(close())
    await waitFor(() => expect(requestIds()).toHaveLength(2))
    say({ rocky: 1, event: "drawing.flushed", requestId: requestIds()[1] })
    await waitFor(() => expect(frame.isConnected).toBe(false))
  })

  it("says why when the save fails in the end", async () => {
    const { user, frame, say, requestIds } = await openDrawing()
    await user.click(close())
    await stillSaving()
    const [requestId] = requestIds()
    say({ rocky: 1, event: "drawing.flushed", requestId, error: "disk full" })
    expect(
      await screen.findByText("Plan.excalidraw could not be saved: disk full"),
    ).toBeTruthy()
    expect(frame.isConnected).toBe(true)
  })

  it("keeps the vault open while a page is still saving", async () => {
    const { user, frame } = await openDrawing()
    await user.keyboard("{Control>}p{/Control}")
    await user.click(
      await screen.findByRole("button", { name: /Switch vault/ }),
    )
    expect(await stillSaving()).toBeTruthy()
    expect(frame.isConnected).toBe(true)
  })

  it("closes a page that hangs once its edits are discarded", async () => {
    const { user } = await openDrawing()
    await user.click(close())
    await stillSaving()
    await user.click(screen.getByRole("button", { name: "Discard" }))
    await waitFor(() =>
      expect(screen.queryByText(/still being saved/i)).toBeNull(),
    )
    await user.click(close())
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Plan.excalidraw" })).toBeNull(),
    )
  })

  it("keeps the tab open and says why when the page could not save", async () => {
    const { user, frame, say, requestId } = await openDrawing()

    await user.click(
      screen.getByRole("button", { name: "Close Plan.excalidraw" }),
    )
    say({
      rocky: 1,
      event: "drawing.flushed",
      requestId: await requestId(),
      error: "disk full",
    })

    expect(
      await screen.findByText(/Plan\.excalidraw could not be saved: disk full/),
    ).toBeTruthy()
    expect(screen.getByRole("tab", { name: "Plan.excalidraw" })).toBeTruthy()
    expect(frame.isConnected).toBe(true)
  })

  it("flushes before the close-tab command too", async () => {
    const { user, frame, say, requestId } = await openDrawing()

    await user.keyboard("{Control>}p{/Control}")
    await user.click(
      await screen.findByRole("button", { name: /Close current tab/ }),
    )
    const id = await requestId()
    expect(frame.isConnected).toBe(true)
    say({ rocky: 1, event: "drawing.flushed", requestId: id })
    await waitFor(() => expect(frame.isConnected).toBe(false))
  })

  it("flushes before another tab replaces the drawing on screen", async () => {
    const { user, frame, say, requestId } = await openDrawing()

    await user.keyboard("{Control>}p{/Control}")
    await user.click(await screen.findByRole("button", { name: /New drawing/ }))
    await screen.findByRole("textbox", { name: "Drawing name" })
    // An empty name is the one it suggests.
    await user.keyboard("{Enter}")
    expect(frame.isConnected).toBe(true)
    say({ rocky: 1, event: "drawing.flushed", requestId: await requestId() })
    await waitFor(() => expect(frame.isConnected).toBe(false))
  })
})
