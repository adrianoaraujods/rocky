import type {
  Client,
  TerminalHost,
  TerminalOptions,
  VaultRef,
  WindowHost,
  WorkspaceSettings,
} from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { PluginPlatform } from "./plugins.ts"
import { FakeFitAddon, FakeTerminal } from "./test-xterm.ts"

vi.mock("@xterm/xterm", async () => ({
  Terminal: (await import("./test-xterm.ts")).FakeTerminal,
}))
vi.mock("@xterm/addon-fit", async () => ({
  FitAddon: (await import("./test-xterm.ts")).FakeFitAddon,
}))
vi.mock("@xterm/addon-serialize", async () => ({
  SerializeAddon: (await import("./test-xterm.ts")).FakeSerializeAddon,
}))

const { App } = await import("./index.ts")

beforeEach(() => {
  FakeTerminal.instances = []
  FakeFitAddon.size = undefined
})
afterEach(cleanup)

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image", "code", "terminal"],
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

function fakeClient(initial: WorkspaceSettings = settings) {
  let current = initial
  const client: Client = {
    async openVault() {},
    async tree() {
      return { name: "", path: "", kind: "folder", children: [] }
    },
    readNote: async () => "",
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
    pendingText: async () => [],
    clearText: async () => undefined,
    contentHash: async () => "hash",
    setText: async () => undefined,
    dependents: async () => [],
    writeNote: unused,
    writeFile: unused,
    writeFileBytes: unused,
    readFile: unused,
    createNote: unused,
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
    restore: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    search: unused,
    backlinks: unused,
    sheetBacklinks: async () => [],
    unreadLinks: async () => [],
    unreadable: async () => [],
    usedBy: unused,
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

/** A host that records the shells it started and what they were sent. */
function fakeHost() {
  const shells: {
    options: TerminalOptions
    written: string[]
    closed: number
  }[] = []
  const host: TerminalHost = {
    async open(options) {
      const shell = { options, written: [] as string[], closed: 0 }
      shells.push(shell)
      return {
        id: shells.length,
        write: async (data) => {
          shell.written.push(data)
        },
        resize: async () => {},
        release: async () => {},
        close: async () => {
          shell.closed += 1
        },
      }
    },
    take: unused,
  }
  return { host, shells }
}

const folder: VaultRef = { kind: "folder", path: "/home/me/Notes" }

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

async function runCommand(
  user: ReturnType<typeof userEvent.setup>,
  name: RegExp,
) {
  await user.keyboard("{Control>}p{/Control}")
  await user.click(await screen.findByRole("button", { name }))
}

type Options = {
  platform?: PluginPlatform
  host?: TerminalHost
  vault?: VaultRef
  client?: Client
  appWindow?: WindowHost
}

function renderApp({
  platform = "desktop",
  host,
  vault = folder,
  client = fakeClient(),
  appWindow,
}: Options = {}) {
  return render(
    <App
      client={client}
      platform={platform}
      terminals={host}
      appWindow={appWindow}
      pickVault={async () => vault}
    />,
  )
}

describe("terminal tabs in the app (issue #99)", () => {
  it("opens a terminal in a tab from the command palette, in the vault root", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)

    await runCommand(user, /New terminal(?! beside)/)

    expect(await screen.findByRole("tab", { name: "Terminal" })).toBeTruthy()
    await waitFor(() => expect(shells).toHaveLength(1))
    expect(shells[0].options.cwd).toBe("")
    expect(FakeTerminal.instances).toHaveLength(1)
  })

  it("sends typing to the shell and shows its output", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(1))

    act(() => FakeTerminal.instances[0].type("ls\r"))
    await waitFor(() => expect(shells[0].written).toEqual(["ls\r"]))
    act(() => shells[0].options.onData(new TextEncoder().encode("a.txt\r\n")))
    expect(FakeTerminal.instances[0].text).toContain("a.txt")
  })

  it("ends the shell when its tab is closed", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(1))

    await user.click(screen.getByRole("button", { name: "Close Terminal" }))

    await waitFor(() => expect(shells[0].closed).toBe(1))
    expect(FakeTerminal.instances[0].disposed).toBe(true)
    expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull()
  })

  it("runs two terminals side by side in two panels, independently", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await runCommand(user, /New terminal beside/)
    await waitFor(() => expect(shells).toHaveLength(2))
    expect(screen.getAllByRole("tab", { name: "Terminal" })).toHaveLength(2)
    expect(screen.getByRole("region", { name: "Panel 2" })).toBeTruthy()

    act(() => FakeTerminal.instances[1].type("two\r"))
    await waitFor(() => expect(shells[1].written).toEqual(["two\r"]))
    expect(shells[0].written).toEqual([])
    act(() => shells[0].options.onData(new TextEncoder().encode("one")))
    expect(FakeTerminal.instances[0].text).toBe("one")
    expect(FakeTerminal.instances[1].text).toBe("")
  })

  it("keeps the shell running while the tab is in the background", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(1))
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(2))

    const tabs = screen.getAllByRole("tab", { name: "Terminal" })
    await user.click(tabs[0])
    expect(shells.map((shell) => shell.closed)).toEqual([0, 0])
  })

  it("starts on the shortcut", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}")
    await waitFor(() => expect(shells).toHaveLength(1))
  })

  it("leaves Ctrl+P and the other keys to the shell while it has focus", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(1))

    const terminalArea = document.querySelector("[data-terminal]")
    expect(terminalArea).toBeTruthy()
    for (const key of ["p", "e", "t", "w", "h"]) {
      const press = new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      terminalArea?.dispatchEvent(press)
      expect(press.defaultPrevented).toBe(false)
    }
    expect(screen.queryByRole("dialog", { name: /command/i })).toBeNull()
  })

  it("lets the zoom's keys through to the app", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    const setZoom = vi.fn<WindowHost["setZoom"]>(async () => {})
    const appWindow = {
      frame: "native",
      zoom: 1,
      setZoom,
      watchZoom: () => () => {},
      watchClose: () => () => {},
    } as Partial<WindowHost> as WindowHost
    renderApp({ host, appWindow })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(1))

    document.querySelector("[data-terminal]")?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "-",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await waitFor(() => expect(setZoom).toHaveBeenCalledWith(0.9))
  })

  describe("where terminals are not offered", () => {
    const cases: [string, () => Options][] = [
      ["on the web", () => ({ platform: "web", host: fakeHost().host })],
      ["on Android", () => ({ platform: "android", host: fakeHost().host })],
      ["without a shell behind the app", () => ({ platform: "desktop" })],
      [
        "in a vault from a self-hosted server",
        () => ({
          host: fakeHost().host,
          vault: { kind: "server", name: "Notes" },
        }),
      ],
      [
        "while the Terminal plugin is off",
        () => ({
          host: fakeHost().host,
          client: fakeClient({
            ...settings,
            enabledPlugins: ["image", "code"],
          }),
        }),
      ],
    ]

    it.each(cases)("no command %s", async (_name, options) => {
      const user = userEvent.setup()
      renderApp(options())
      await openVault(user)
      await user.keyboard("{Control>}p{/Control}")
      await screen.findByRole("button", { name: /Quick open/ })
      expect(screen.queryByRole("button", { name: /New terminal/ })).toBeNull()
    })

    it("and its shortcut does nothing on a server's vault", async () => {
      const { host, shells } = fakeHost()
      const user = userEvent.setup()
      renderApp({ host, vault: { kind: "server", name: "Notes" } })
      await openVault(user)
      await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}")
      expect(shells).toHaveLength(0)
      expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull()
    })
  })

  it("closes its terminals when the plugin is turned off", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(1))

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))
    await user.click(screen.getByRole("switch", { name: "Terminal" }))

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull(),
    )
    await waitFor(() => expect(shells[0].closed).toBe(1))
  })

  it("ends every shell when the vault is closed", async () => {
    const { host, shells } = fakeHost()
    const user = userEvent.setup()
    renderApp({ host })
    await openVault(user)
    await runCommand(user, /New terminal(?! beside)/)
    await waitFor(() => expect(shells).toHaveLength(1))

    await user.click(screen.getByRole("button", { name: "Switch vault" }))

    await waitFor(() => expect(shells[0].closed).toBe(1))
  })
})
