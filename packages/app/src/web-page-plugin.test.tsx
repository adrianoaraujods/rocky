import type {
  Client,
  Trash,
  VaultRef,
  WebPageHost,
  WebPageOptions,
  WorkspaceSettings,
} from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"
import { initialLayout, layout, type LayoutState } from "./layout.ts"
import { serializeLayout } from "./layout-persist.ts"
import type { PluginPlatform } from "./plugins.ts"
import { buildRegistry } from "./registry.ts"
import { BUILT_IN_PLUGINS } from "./plugins.ts"

afterEach(cleanup)

const trashed: Trash = { system: false, entries: [] }

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

function fakeClient(options: { enabled?: string[]; layout?: string } = {}) {
  let current: WorkspaceSettings = {
    ignore: [],
    noteNameCollisions: "warn",
    linkTarget: "shortest",
    doubleBracket: false,
    snippets: [],
    enabledPlugins: options.enabled ?? ["image", "code", "web-page"],
  }
  const client: Client = {
    async openVault() {},
    async tree() {
      return { name: "", path: "", kind: "folder", children: [] }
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
      return options.layout ?? null
    },
    async writeLayout() {},
    async trashed() {
      return trashed
    },
    async restore(path) {
      return path
    },
    readNote: unused,
    writeNote: unused,
    readFile: unused,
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
    dependents: async () => [],
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    watchVault: () => () => {},
    dispose() {},
  }
  return client
}

function fakeHost() {
  const opened: { options: WebPageOptions; closed: boolean }[] = []
  const host: WebPageHost = {
    async open(options) {
      const record = { options, closed: false }
      opened.push(record)
      return {
        setBounds: async () => {},
        setVisible: async () => {},
        navigate: async () => {},
        back: async () => {},
        forward: async () => {},
        reload: async () => {},
        close: async () => {
          record.closed = true
        },
      }
    },
  }
  return { host, opened }
}

const picks = (): (() => Promise<VaultRef>) => async () => ({
  kind: "folder",
  path: "/home/me/Notes",
})

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
  // The folders start closed; a click on a disabled button does nothing.
  await user.click(screen.getByRole("button", { name: "Expand all" }))
}

function renderApp(
  client: Client,
  options: {
    platform?: PluginPlatform
    host?: WebPageHost
    external?: string[]
  } = {},
) {
  const user = userEvent.setup()
  render(
    <App
      client={client}
      pickVault={picks()}
      platform={options.platform ?? "desktop"}
      webPages={options.host}
      openExternal={(url) => {
        options.external?.push(url)
      }}
    />,
  )
  return user
}

async function runCommand(
  user: ReturnType<typeof userEvent.setup>,
  name: RegExp,
) {
  await user.keyboard("{Control>}p{/Control}")
  await user.click(await screen.findByRole("button", { name }))
}

function saved(): string {
  let state: LayoutState = initialLayout(
    buildRegistry(BUILT_IN_PLUGINS, undefined).tools,
  )
  state = layout(state, {
    type: "openWebPage",
    url: "https://example.com/saved",
  })
  return serializeLayout(state)
}

describe("the web page plugin in the app (issue #101)", () => {
  it("opens a blank web page tab from the palette, and loads what is typed", async () => {
    const { host, opened } = fakeHost()
    const user = renderApp(fakeClient(), { host })
    await openVault(user)

    await runCommand(user, /Open web page/)

    expect(
      await screen.findByRole("tab", { name: "New web page" }),
    ).toBeTruthy()
    expect(opened).toHaveLength(0)
    await user.type(
      screen.getByRole("textbox", { name: "Address" }),
      "example.com/docs{Enter}",
    )

    await waitFor(() => expect(opened).toHaveLength(1))
    expect(opened[0].options.url).toBe("https://example.com/docs")
    expect(await screen.findByRole("tab", { name: "example.com" })).toBeTruthy()

    // The page's title names the tab.
    act(() => opened[0].options.onEvent({ type: "title", title: "Docs" }))
    expect(await screen.findByRole("tab", { name: "Docs" })).toBeTruthy()
  })

  it("closes the page's webview with its tab", async () => {
    const { host, opened } = fakeHost()
    const user = renderApp(fakeClient(), { host })
    await openVault(user)
    await runCommand(user, /Open web page/)
    await user.type(
      screen.getByRole("textbox", { name: "Address" }),
      "example.com{Enter}",
    )
    await waitFor(() => expect(opened).toHaveLength(1))

    await user.click(screen.getByRole("button", { name: "Close example.com" }))

    await waitFor(() => expect(opened[0].closed).toBe(true))
  })

  it("opens a page's new-window request as a tab of its own", async () => {
    const { host, opened } = fakeHost()
    const user = renderApp(fakeClient(), { host })
    await openVault(user)
    await runCommand(user, /Open web page/)
    await user.type(
      screen.getByRole("textbox", { name: "Address" }),
      "example.com{Enter}",
    )
    await waitFor(() => expect(opened).toHaveLength(1))

    act(() =>
      opened[0].options.onEvent({
        type: "new-window",
        url: "https://example.org/popup",
      }),
    )

    await waitFor(() => expect(opened).toHaveLength(2))
    expect(opened[1].options.url).toBe("https://example.org/popup")
  })

  it("offers nothing while the plugin is off", async () => {
    const { host } = fakeHost()
    const user = renderApp(fakeClient({ enabled: ["image", "code"] }), { host })
    await openVault(user)

    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("button", { name: /Quick open/ })
    expect(screen.queryByRole("button", { name: /Open web page/ })).toBeNull()
  })

  it("is not offered on the web or on Android, though a vault lists it as on", async () => {
    for (const platform of ["web", "android"] as const) {
      const { host } = fakeHost()
      const user = renderApp(fakeClient(), { host, platform })
      await openVault(user)

      await user.keyboard("{Control>}p{/Control}")
      await screen.findByRole("button", { name: /Quick open/ })
      expect(screen.queryByRole("button", { name: /Open web page/ })).toBeNull()
      cleanup()
    }
  })

  it("lists the plugin on the web as one that cannot be turned on", async () => {
    const user = renderApp(fakeClient({ enabled: ["image", "code"] }), {
      platform: "web",
    })
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))

    expect(screen.getByRole("switch", { name: "Web pages" })).toHaveProperty(
      "disabled",
      true,
    )
    // Terminals and template scripts are desktop only too: one reason per plugin.
    expect(screen.getAllByText(/runs on desktop, not on web/).length).toBe(3)
  })

  it("is not offered when the shell has no web page host", async () => {
    const user = renderApp(fakeClient())
    await openVault(user)

    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("button", { name: /Quick open/ })
    expect(screen.queryByRole("button", { name: /Open web page/ })).toBeNull()
  })

  it("closes web page tabs when the plugin is turned off", async () => {
    const { host, opened } = fakeHost()
    const user = renderApp(fakeClient(), { host })
    await openVault(user)
    await runCommand(user, /Open web page/)
    await user.type(
      screen.getByRole("textbox", { name: "Address" }),
      "example.com{Enter}",
    )
    await waitFor(() => expect(opened).toHaveLength(1))

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))
    await user.click(screen.getByRole("switch", { name: "Web pages" }))
    await user.keyboard("{Escape}")

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "example.com" })).toBeNull(),
    )
    expect(opened[0].closed).toBe(true)
  })

  describe("restoring the layout", () => {
    it("brings a web page tab back while the plugin is on", async () => {
      const { host, opened } = fakeHost()
      const user = renderApp(fakeClient({ layout: saved() }), { host })
      await openVault(user)

      expect(
        await screen.findByRole("tab", { name: "example.com" }),
      ).toBeTruthy()
      await waitFor(() => expect(opened).toHaveLength(1))
      expect(opened[0].options.url).toBe("https://example.com/saved")
    })

    it("drops it while the plugin is off", async () => {
      const { host, opened } = fakeHost()
      const user = renderApp(
        fakeClient({ layout: saved(), enabled: ["image", "code"] }),
        { host },
      )
      await openVault(user)

      await screen.findByRole("tab", { name: "Files" })
      expect(screen.queryByRole("tab", { name: "example.com" })).toBeNull()
      expect(opened).toHaveLength(0)
    })
  })
})

describe("saving and opening Internet Shortcuts (issue #102)", () => {
  it("saves the current navigated address in the chosen folder and opens the new tree entry", async () => {
    const client = fakeClient()
    const files = new Map<string, string>()
    client.tree = async () => ({
      name: "",
      path: "",
      kind: "folder",
      children: [
        {
          name: "Sites",
          path: "Sites",
          kind: "folder",
          children: Array.from(files.keys(), (path) => ({
            name: path.slice("Sites/".length),
            path,
            kind: "file",
            children: [],
          })),
        },
      ],
    })
    client.createFile = async (folder, name, text) => {
      const path = `${folder}/${name}`
      files.set(path, text)
      return path
    }
    client.readFile = async (path) => new TextEncoder().encode(files.get(path))
    const { host, opened } = fakeHost()
    const user = renderApp(client, { host })
    await openVault(user)

    await runCommand(user, /Open web page/)
    await user.type(
      screen.getByRole("textbox", { name: "Address" }),
      "example.com/start{Enter}",
    )
    await waitFor(() => expect(opened).toHaveLength(1))
    const url = "https://example.com/docs?tab=api#start"
    act(() =>
      opened[0].options.onEvent({
        type: "navigated",
        url,
        canGoBack: true,
        canGoForward: false,
      }),
    )

    await runCommand(user, /Save web page as shortcut/)
    await user.click(await screen.findByRole("button", { name: "Sites" }))
    const filename = "Web page - example.com.url"
    await user.click(await screen.findByRole("button", { name: filename }))
    expect(files.get(`Sites/${filename}`)).toBe(
      `[InternetShortcut]\r\nURL=${url}\r\n`,
    )
    await waitFor(() => expect(opened).toHaveLength(2))
    expect(opened[1].options.url).toBe(url)
  })

  it("opens an Android shortcut externally and rejects an unsafe URL", async () => {
    const client = fakeClient()
    client.tree = async () => ({
      name: "",
      path: "",
      kind: "folder",
      children: ["Valid.url", "Unsafe.URL"].map((path) => ({
        name: path,
        path,
        kind: "file",
        children: [],
      })),
    })
    client.readFile = async (path) =>
      new TextEncoder().encode(
        `[InternetShortcut]\nURL=${path === "Valid.url" ? "https://example.com/" : "file:///local"}\n`,
      )
    const external: string[] = []
    const user = renderApp(client, { platform: "android", external })
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Valid.url" }))
    await waitFor(() => expect(external).toEqual(["https://example.com/"]))
    await user.click(screen.getByRole("button", { name: "Unsafe.URL" }))
    expect(
      await screen.findByText(
        /does not contain a valid HTTP or HTTPS shortcut/,
      ),
    ).toBeTruthy()
    expect(external).toEqual(["https://example.com/"])
  })
})
