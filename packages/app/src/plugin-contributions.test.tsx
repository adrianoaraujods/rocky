import type { Client, Trash, VaultRef, WorkspaceSettings } from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"
import { initialLayout } from "./layout.ts"
import { serializeLayout } from "./layout-persist.ts"
import {
  BUILT_IN_PLUGINS,
  type PluginManifest,
  validatePluginManifest,
} from "./plugins.ts"
import { buildRegistry } from "./registry.ts"

afterEach(cleanup)

/** A plugin that contributes every kind of contribution this ticket adds. */
const gallery = validatePluginManifest({
  id: "gallery",
  name: "Gallery",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "declarative",
  permissions: [],
  contributes: {
    documentTypes: [],
    tools: [
      {
        id: "gallery",
        name: "Gallery",
        defaultEdge: "right",
        view: "toc",
        extra: { title: "New gallery" },
      },
    ],
    commands: [
      {
        id: "gallery.theme",
        title: "Flip the theme from the gallery",
        runs: "toggle-theme",
      },
    ],
    keybindings: [{ command: "gallery.theme", key: "Mod+Shift+L" }],
    settings: [
      {
        key: "gallery.compact",
        type: "boolean",
        title: "Compact gallery",
        default: false,
      },
    ],
  },
})
const plugins: PluginManifest[] = [...BUILT_IN_PLUGINS, gallery]

const base: WorkspaceSettings = {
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

function fakeClient(options: { enabled?: string[]; layout?: string } = {}) {
  let current: WorkspaceSettings = {
    ...base,
    enabledPlugins: options.enabled ?? base.enabledPlugins,
  }
  const written: WorkspaceSettings[] = []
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
      written.push(next)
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
  return { client, written }
}

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

async function switchPlugin(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(screen.getByRole("button", { name: "Workspace settings" }))
  await user.click(await screen.findByRole("tab", { name: "Plugins" }))
  await user.click(screen.getByRole("switch", { name }))
  await user.keyboard("{Escape}")
}

describe("plugin contributions in the app (ADR-0029)", () => {
  it("lists Rocky's own tools from the core plugin, on the left", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} plugins={plugins} pickVault={picks()} />)
    await openVault(user)

    for (const name of ["Files", "Search", "Backlinks", "Outline"]) {
      expect(screen.getByRole("tab", { name })).toBeTruthy()
    }
    expect(screen.queryByRole("tab", { name: "Gallery" })).toBeNull()
  })

  it("places a plugin's tool on its default edge when the plugin is turned on, and removes it when turned off", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    const { container } = render(
      <App client={client} plugins={plugins} pickVault={picks()} />,
    )
    await openVault(user)

    await switchPlugin(user, "Gallery")

    const tab = await screen.findByRole("tab", { name: "Gallery" })
    expect(tab.closest("[data-edge]")?.getAttribute("data-edge")).toBe("right")
    expect(container.querySelector("[data-edge=right]")).not.toBeNull()
    // It has no close button: a permanent instance.
    expect(screen.queryByRole("button", { name: "Close Gallery" })).toBeNull()

    await switchPlugin(user, "Gallery")

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Gallery" })).toBeNull(),
    )
    expect(container.querySelector("[data-edge=right]")).toBeNull()
  })

  it("removes the plugin's extra instances with it", async () => {
    const { client } = fakeClient({ enabled: ["image", "code", "gallery"] })
    const user = userEvent.setup()
    render(<App client={client} plugins={plugins} pickVault={picks()} />)
    await openVault(user)
    await user.keyboard("{Control>}p{/Control}")
    await user.click(await screen.findByRole("button", { name: /New gallery/ }))
    expect(screen.getAllByRole("tab", { name: "Gallery" })).toHaveLength(2)

    await switchPlugin(user, "Gallery")

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Gallery" })).toBeNull(),
    )
  })

  it("lists the plugin's commands only while it is on, and runs the built-in one it names", async () => {
    const { client } = fakeClient({ enabled: ["image", "code", "gallery"] })
    const user = userEvent.setup()
    render(
      <App
        client={client}
        plugins={plugins}
        initialTheme="light"
        pickVault={picks()}
      />,
    )
    await openVault(user)
    await user.keyboard("{Control>}p{/Control}")
    expect(
      await screen.findByRole("button", { name: /Show Gallery/ }),
    ).toBeTruthy()
    await user.click(
      screen.getByRole("button", { name: /Flip the theme from the gallery/ }),
    )

    expect(
      await screen.findByRole("button", { name: "Switch to light theme" }),
    ).toBeTruthy()

    await switchPlugin(user, "Gallery")
    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("button", { name: /Quick open/ })
    expect(screen.queryByRole("button", { name: /Show Gallery/ })).toBeNull()
    expect(screen.queryByRole("button", { name: /Flip the theme/ })).toBeNull()
  })

  it("shows a plugin's key combination in the palette and runs its command with it", async () => {
    const { client } = fakeClient({ enabled: ["image", "code", "gallery"] })
    const user = userEvent.setup()
    render(
      <App
        client={client}
        plugins={plugins}
        initialTheme="light"
        pickVault={picks()}
      />,
    )
    await openVault(user)

    await user.keyboard("{Control>}{Shift>}l{/Shift}{/Control}")

    expect(
      await screen.findByRole("button", { name: "Switch to light theme" }),
    ).toBeTruthy()
    await user.keyboard("{Control>}p{/Control}")
    const entry = await screen.findByRole("button", {
      name: /Flip the theme from the gallery/,
    })
    expect(entry.textContent).toContain("Ctrl+Shift+L")
  })

  it("stops listening for a key whose plugin is turned off", async () => {
    const { client } = fakeClient({ enabled: ["image", "code", "gallery"] })
    const user = userEvent.setup()
    render(
      <App
        client={client}
        plugins={plugins}
        initialTheme="light"
        pickVault={picks()}
      />,
    )
    await openVault(user)
    await switchPlugin(user, "Gallery")

    await user.keyboard("{Control>}{Shift>}l{/Shift}{/Control}")

    expect(
      screen.getByRole("button", { name: "Switch to dark theme" }),
    ).toBeTruthy()
  })

  it("shows a plugin's settings in the settings dialog and keeps them in the vault's settings", async () => {
    const { client, written } = fakeClient({
      enabled: ["image", "code", "gallery"],
    })
    const user = userEvent.setup()
    render(<App client={client} plugins={plugins} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Workspace settings" }))

    // Rocky's own settings are the core plugin's.
    expect(await screen.findByText("Notes with the same name")).toBeTruthy()
    await user.click(screen.getByRole("checkbox", { name: "Compact gallery" }))

    await waitFor(() =>
      expect(written.at(-1)).toMatchObject({ "gallery.compact": true }),
    )
  })

  it("hides a plugin's settings while it is off, and lists no switch for the core plugin", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} plugins={plugins} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Workspace settings" }))

    await screen.findByText("Notes with the same name")
    expect(
      screen.queryByRole("checkbox", { name: "Compact gallery" }),
    ).toBeNull()
    await user.click(screen.getByRole("tab", { name: "Plugins" }))
    expect(screen.queryByRole("switch", { name: "Rocky" })).toBeNull()
    expect(screen.getByRole("switch", { name: "Gallery" })).toBeTruthy()
  })

  it("restores a saved tool tab only while its plugin is on", async () => {
    const saved = serializeLayout(
      initialLayout(buildRegistry(plugins, ["gallery"]).tools),
    )

    for (const [enabled, shown] of [
      [["image", "code", "gallery"], true],
      [["image", "code"], false],
    ] as const) {
      const { client } = fakeClient({ enabled: [...enabled], layout: saved })
      const user = userEvent.setup()
      const { unmount } = render(
        <App client={client} plugins={plugins} pickVault={picks()} />,
      )
      await openVault(user)

      await waitFor(() =>
        expect(screen.queryByRole("tab", { name: "Gallery" }) !== null).toBe(
          shown,
        ),
      )
      // Every other tool is where it was.
      expect(screen.getByRole("tab", { name: "Files" })).toBeTruthy()
      unmount()
    }
  })
})
