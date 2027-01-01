import type { Client, TreeNode, VaultRef } from "@rocky/client"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import { ribbon } from "./test-tools.ts"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function key(vault: VaultRef): string {
  return vault.kind === "folder" ? vault.path : vault.name
}

/** A folder picker where the user always picks `path`. */
function picks(path: string): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path })
}

async function unused(): Promise<never> {
  throw new Error("not used by the vault picker")
}

/** A client over in-memory vaults, keyed by folder path or browser name. */
function fakeClient(
  vaults: Record<string, Record<string, string>>,
  recent: VaultRef[] = [],
): Client & { opened: VaultRef[]; written: Map<string, string> } {
  let open: Record<string, string> | undefined
  const opened: VaultRef[] = []
  const written = new Map<string, string>()
  return {
    opened,
    written,
    async openVault(vault) {
      open = vaults[key(vault)]
      if (!open) throw new Error(`no vault at ${key(vault)}`)
      opened.push(vault)
    },
    async tree() {
      const children: TreeNode[] = Object.keys(open ?? {}).map((path) => ({
        name: path,
        path,
        kind: "note",
        children: [],
      }))
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote(path) {
      return open?.[path] ?? ""
    },
    async writeNote(path, text) {
      written.set(path, text)
    },
    async recentVaults() {
      return recent
    },
    // The picker never creates, renames, or reads properties or settings.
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
}

function sidebar() {
  return screen.getByRole("navigation", { name: "Vault" })
}

/** Where the toasts are. */
function toasts() {
  return within(screen.getByRole("region", { name: "Notifications" }))
}

/** Has `client` open vaults only once `answer` is called. */
function answering(client: Client) {
  const { openVault } = client
  const slow = { answer: () => {} }
  client.openVault = async (vault) => {
    await new Promise<void>((done) => (slow.answer = done))
    return openVault(vault)
  }
  return slow
}

describe("Opening a vault", () => {
  it("opens the folder the user picks", async () => {
    const user = userEvent.setup()
    const client = fakeClient({ "/home/me/Notes": { "Ideas.typ": "" } })
    render(<App client={client} pickVault={picks("/home/me/Notes")} />)

    await user.click(screen.getByRole("button", { name: "Open folder…" }))

    expect(await screen.findByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(client.opened).toEqual([{ kind: "folder", path: "/home/me/Notes" }])
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy()
  })

  it("offers browser storage next to the folder picker when asked to", async () => {
    const user = userEvent.setup()
    const client = fakeClient({ "My vault": { "Ideas.typ": "" } })
    render(
      <App client={client} pickVault={picks("/unused")} offerBrowserVault />,
    )

    expect(screen.getByRole("button", { name: "Open folder…" })).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Open browser vault" }))

    expect(await screen.findByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(client.opened).toEqual([{ kind: "browser", name: "My vault" }])
  })

  it("says what a vault is only to someone with no recent vaults", async () => {
    const first = render(
      <App client={fakeClient({})} pickVault={picks("/x")} />,
    )
    expect(
      await screen.findByRole("heading", { name: "Open a vault to start" }),
    ).toBeTruthy()
    first.unmount()

    render(
      <App
        client={fakeClient({}, [{ kind: "folder", path: "/home/me/Notes" }])}
        pickVault={picks("/x")}
      />,
    )
    expect(await screen.findByText("Recent vaults")).toBeTruthy()
    expect(
      screen.queryByRole("heading", { name: "Open a vault to start" }),
    ).toBeNull()
  })

  it("says so when the recent vaults cannot be read, and reads them again when asked", async () => {
    const user = userEvent.setup()
    const client = fakeClient({}, [{ kind: "folder", path: "/home/me/Notes" }])
    const { recentVaults } = client
    client.recentVaults = async () => {
      throw new Error("the database is broken")
    }
    render(<App client={client} pickVault={picks("/x")} />)

    expect((await screen.findByRole("alert")).textContent).toContain(
      "The recent vaults could not be read: the database is broken",
    )
    // It is not known to be the first run.
    expect(
      screen.queryByRole("heading", { name: "Open a vault to start" }),
    ).toBeNull()

    client.recentVaults = recentVaults
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByRole("button", { name: /^Notes/ })).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(document.activeElement).toBe(pickButton())
  })

  it("does nothing when the user cancels the picker", async () => {
    const user = userEvent.setup()
    const client = fakeClient({})
    render(<App client={client} pickVault={async () => undefined} />)

    await user.click(screen.getByRole("button", { name: "Open folder…" }))

    expect(client.opened).toEqual([])
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("button", { name: "Open folder…" })).toBeTruthy()
  })

  it("lists recent vaults by folder name and reopens one", async () => {
    const user = userEvent.setup()
    const client = fakeClient({ "/home/me/Work": { "Plan.typ": "" } }, [
      { kind: "folder", path: "/home/me/Work" },
      { kind: "folder", path: "/home/me/Notes" },
    ])
    render(<App client={client} pickVault={async () => undefined} />)

    const recent = await screen.findByRole("list", { name: "Recent vaults" })
    expect(recent.textContent).toContain("Work")
    expect(recent.textContent).toContain("Notes")
    await user.click(screen.getByRole("button", { name: /^Work/ }))

    expect(await screen.findByRole("button", { name: "Plan" })).toBeTruthy()
    expect(client.opened).toEqual([{ kind: "folder", path: "/home/me/Work" }])
  })

  it("explains when a recent vault cannot be opened", async () => {
    const user = userEvent.setup()
    const client = fakeClient({}, [{ kind: "folder", path: "/gone/Old" }])
    render(<App client={client} pickVault={async () => undefined} />)

    await user.click(await screen.findByRole("button", { name: /^Old/ }))

    expect(await toasts().findByText(/^Old could not be opened/)).toBeTruthy()
  })

  it("says so in a toast only when it takes long, with the app on screen but out of use", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const client = fakeClient({ "/home/me/Notes": { "Ideas.typ": "" } })
    const slow = answering(client)
    render(<App client={client} pickVault={picks("/home/me/Notes")} />)
    const bar = screen.getByRole("region", { name: "Ribbon" })
    const tree = sidebar()

    fireEvent.click(screen.getByRole("button", { name: "Open folder…" }))
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(toasts().queryByText("Opening Notes…")).toBeNull()

    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(toasts().getByText("Opening Notes…").closest("[inert]")).toBeNull()
    expect(bar.isConnected && tree.isConnected).toBe(true)
    expect(bar.closest("[inert]")?.contains(tree)).toBe(true)
    await user.keyboard("{Control>}p{/Control}")
    expect(screen.queryByRole("dialog")).toBeNull()

    await act(async () => slow.answer())
    expect(await screen.findByRole("button", { name: "Ideas" })).toBeTruthy()
    await waitFor(() =>
      expect(toasts().queryByText("Opening Notes…")).toBeNull(),
    )
    expect(bar.isConnected).toBe(true)
    expect(bar.closest("[inert]")).toBeNull()
  })

  it("puts the reason a vault does not open in the toast's place, until the user dismisses it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = fakeClient({}, [{ kind: "folder", path: "/gone/Old" }])
    const slow = answering(client)
    render(<App client={client} pickVault={async () => undefined} />)

    fireEvent.click(await screen.findByRole("button", { name: /^Old/ }))
    expect(await toasts().findByText("Opening Old…")).toBeTruthy()
    await act(async () => slow.answer())

    expect(await toasts().findByText(/^Old could not be opened/)).toBeTruthy()
    expect(toasts().queryByText("Opening Old…")).toBeNull()
    expect(pickButton()?.closest("[inert]")).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(toasts().getByText(/^Old could not be opened/)).toBeTruthy()

    fireEvent.click(toasts().getByRole("button", { name: "Dismiss" }))
    await waitFor(() => expect(toasts().queryByText(/^Old/)).toBeNull())
  })

  it("drops the reason once a vault is opened again", async () => {
    const user = userEvent.setup()
    const vaults: Record<string, Record<string, string>> = {}
    const client = fakeClient(vaults, [{ kind: "folder", path: "/gone/Old" }])
    render(<App client={client} pickVault={async () => undefined} />)
    await user.click(await screen.findByRole("button", { name: /^Old/ }))
    await toasts().findByText(/^Old could not be opened/)

    vaults["/gone/Old"] = { "Ideas.typ": "" }
    await user.click(screen.getByRole("button", { name: /^Old/ }))

    expect(await screen.findByRole("button", { name: "Ideas" })).toBeTruthy()
    await waitFor(() =>
      expect(toasts().queryByText(/could not be opened/)).toBeNull(),
    )
  })

  it("says that a vault is closing when that takes long", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const client = device(
      { "/home/me/Notes": { "Ideas.typ": "" } },
      { kind: "folder", path: "/home/me/Notes" },
    ).start()
    const slow = { answer: () => {} }
    client.writeLayout = () => new Promise<void>((done) => (slow.answer = done))
    render(<App client={client} pickVault={picks("/unused")} />)

    // The vault closes once its changed layout is saved.
    fireEvent.click(await screen.findByRole("button", { name: "Ideas" }))
    await screen.findByRole("tab", { name: "Ideas" })
    fireEvent.click(screen.getByRole("button", { name: "Switch vault" }))
    expect(await toasts().findByText("Closing Notes…")).toBeTruthy()

    await act(async () => slow.answer())
    expect(
      await screen.findByRole("button", { name: "Open folder…" }),
    ).toBeTruthy()
    await waitFor(() => expect(toasts().queryByText(/Notes/)).toBeNull())
  })

  it("can switch to another vault", async () => {
    const user = userEvent.setup()
    const client = fakeClient(
      { "/a/One": { "First.typ": "" }, "/b/Two": { "Second.typ": "" } },
      [{ kind: "folder", path: "/b/Two" }],
    )
    render(<App client={client} pickVault={picks("/a/One")} />)
    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    await screen.findByRole("button", { name: "First" })

    await user.click(ribbon().getByRole("button", { name: "Switch vault" }))
    await user.click(await screen.findByRole("button", { name: /^Two/ }))

    expect(await screen.findByRole("button", { name: "Second" })).toBeTruthy()
    expect(sidebar().textContent).not.toContain("First")
  })

  it("never writes a welcome note into an empty folder", async () => {
    const user = userEvent.setup()
    const client = fakeClient({ "/home/me/Empty": {} })
    render(
      <App
        client={client}
        pickVault={async () => ({ kind: "folder", path: "/home/me/Empty" })}
      />,
    )

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    await screen.findByRole("heading", { name: "Empty" })

    expect(client.written.size).toBe(0)
  })
})

/**
 * A device that remembers the vault opened last, as the desktop and the browser
 * do: the clients of its starts share what it remembers.
 */
function device(
  vaults: Record<string, Record<string, string>>,
  open: VaultRef | undefined,
) {
  const remembered = { open }
  const recent = open ? [open] : []
  return {
    vaults,
    remembered,
    start(): ReturnType<typeof fakeClient> {
      const client = fakeClient(vaults, recent)
      const { openVault } = client
      return Object.assign(client, {
        openVault: async (vault: VaultRef) => {
          await openVault(vault)
          remembered.open = vault
        },
        lastVault: async () => remembered.open ?? null,
      })
    },
  }
}

const pickButton = () => screen.queryByRole("button", { name: "Open folder…" })

/** Starts Rocky; `flashed` is whether the picker was there at any time. */
function start(client: Client) {
  const seen = { flashed: false }
  const look = () => {
    if (document.body.textContent.includes("Open folder…")) seen.flashed = true
  }
  const observer = new MutationObserver(look)
  observer.observe(document.body, { childList: true, subtree: true })
  const app = render(<App client={client} pickVault={picks("/unused")} />)
  look()
  return { ...app, seen }
}

describe("Starting Rocky", () => {
  const notes: VaultRef = { kind: "folder", path: "/home/me/Notes" }

  it("opens the vault opened last, without showing the picker first", async () => {
    const client = device(
      { "/home/me/Notes": { "Ideas.typ": "" } },
      notes,
    ).start()

    const { seen } = start(client)

    expect(await screen.findByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(client.opened).toEqual([notes])
    expect(seen.flashed).toBe(false)
  })

  it("shows the picker when there is no vault to open", async () => {
    const client = device({}, undefined).start()

    start(client)

    expect(
      await screen.findByRole("button", { name: "Open folder…" }),
    ).toBeTruthy()
    expect(client.opened).toEqual([])
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("opens the vault opened last, also when it was closed on the picker", async () => {
    const user = userEvent.setup()
    const remembering = device({ "/home/me/Notes": { "Ideas.typ": "" } }, notes)
    const first = start(remembering.start())
    await user.click(
      await ribbon().findByRole("button", { name: "Switch vault" }),
    )
    await screen.findByRole("button", { name: "Open folder…" })
    first.unmount()

    const client = remembering.start()
    const { seen } = start(client)

    expect(await screen.findByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(client.opened).toEqual([notes])
    expect(seen.flashed).toBe(false)
  })

  it("shows the picker with a message that names a vault that is gone", async () => {
    const client = device({}, notes).start()

    start(client)

    expect(await toasts().findByText(/^Notes could not be opened/)).toBeTruthy()
    expect(pickButton()).toBeTruthy()
    expect(client.opened).toEqual([])
  })

  it("shows that message on a phone too, where the picker is in a drawer", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    start(device({}, notes).start())

    const message = await toasts().findByText(/^Notes could not be opened/)
    expect(message.closest("[inert]")).toBeNull()
    expect(pickButton()?.closest("[inert]")).toBeNull()
    expect(pickButton()?.closest("[role=dialog]")).toBeTruthy()

    // The keyboard gets from the drawer to the message, and back.
    const user = userEvent.setup()
    const dismiss = toasts().getByRole("button", { name: "Dismiss" })
    for (let i = 0; i < 20 && document.activeElement !== dismiss; i++)
      await user.tab()
    expect(document.activeElement).toBe(dismiss)
    await user.tab()
    expect(document.activeElement?.closest("[role=dialog]")).toBeTruthy()
  })

  it("lets the user leave a vault that does not answer, which then opens nothing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const remembering = device(
      {
        "/home/me/Notes": { "Ideas.typ": "" },
        "/home/me/Work": { "Plan.typ": "" },
      },
      notes,
    )
    const client = remembering.start()
    const { openVault } = client
    const slow: { answer?: () => void } = {}
    client.openVault = async (vault) => {
      if (vault === notes)
        await new Promise<void>((done) => (slow.answer = done))
      else await openVault(vault)
    }
    render(<App client={client} pickVault={picks("/home/me/Work")} />)
    await toasts().findByText("Opening Notes…")
    const leave = { name: "Choose another vault" }
    expect(screen.queryByRole("button", leave)).toBeNull()

    await act(() => vi.advanceTimersByTimeAsync(6000))
    // The toast draws a change a tick after it is told of it.
    await user.click(await screen.findByRole("button", leave))

    await waitFor(() =>
      expect(toasts().queryByText("Opening Notes…")).toBeNull(),
    )
    await user.click(
      await screen.findByRole("button", { name: "Open folder…" }),
    )
    expect(await screen.findByRole("button", { name: "Plan" })).toBeTruthy()

    await act(async () => slow.answer?.())
    expect(screen.getByRole("heading", { name: "Work" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Plan" })).toBeTruthy()
    expect(remembering.remembered.open).toEqual({
      kind: "folder",
      path: "/home/me/Work",
    })
  })

  it("leaves a browser vault that was emptied empty", async () => {
    const vault: VaultRef = { kind: "browser", name: "My vault" }
    const client = device({ "My vault": {} }, vault).start()

    start(client)

    expect(
      await screen.findByRole("heading", { name: "My vault" }),
    ).toBeTruthy()
    expect(client.written.size).toBe(0)
  })

  it("shows the picker when which one was opened last cannot be read", async () => {
    const client = device({}, notes).start()
    client.lastVault = async () => {
      throw new Error("the database is broken")
    }

    start(client)

    expect((await screen.findByRole("alert")).textContent).toContain(
      "the database is broken",
    )
    expect(pickButton()).toBeTruthy()
  })
})

/** A client that can take vaults off its list, once `answer` lets it. */
function removing(listed: VaultRef[], answer = async () => {}) {
  const removed: VaultRef[] = []
  const client = Object.assign(fakeClient({}, listed), {
    removeRecentVault: async (vault: VaultRef) => {
      await answer()
      removed.push(vault)
    },
  })
  render(<App client={client} pickVault={picks("/unused")} />)
  return { client, removed }
}
const entry = (name: string) =>
  screen.queryByRole("button", { name: new RegExp(`^${name}`) })
const removeButton = (name: string) =>
  screen.findByRole("button", { name: `Remove ${name} from recent vaults` })

describe("Removing a vault from the recent vaults", () => {
  const notes: VaultRef = { kind: "folder", path: "/home/me/Notes" }
  const work: VaultRef = { kind: "folder", path: "/home/me/Work" }
  const old: VaultRef = { kind: "folder", path: "/home/me/Old" }

  it("takes it off the list at once and opens nothing", async () => {
    const user = userEvent.setup()
    // An answer that never comes: the list does not wait for it.
    const { client } = removing([notes, work], () => new Promise(() => {}))

    await user.click(await removeButton("Notes"))

    expect(entry("Notes")).toBeNull()
    expect(entry("Work")).toBeTruthy()
    expect(client.opened).toEqual([])
  })

  it("moves the keyboard focus to the next entry, or to the one before the last", async () => {
    const user = userEvent.setup()
    const { removed } = removing([notes, work, old])

    ;(await removeButton("Work")).focus()
    await user.keyboard("{Enter}")
    expect(document.activeElement).toBe(await removeButton("Old"))
    await user.keyboard("{Enter}")
    expect(document.activeElement).toBe(await removeButton("Notes"))

    expect(removed).toEqual([work, old])
  })

  it("shows the first-run text after the last one, with the focus on the way to open a vault", async () => {
    const user = userEvent.setup()
    removing([notes])

    ;(await removeButton("Notes")).focus()
    await user.keyboard("{Enter}")

    expect(
      screen.getByRole("heading", { name: "Open a vault to start" }),
    ).toBeTruthy()
    expect(screen.queryByText("Recent vaults")).toBeNull()
    expect(document.activeElement).toBe(pickButton())
  })

  it("lists it again and says why when it cannot be removed, until it can", async () => {
    const user = userEvent.setup()
    let full = true
    removing([notes, work], async () => {
      if (full) throw new Error("disk full")
    })

    await user.click(await removeButton("Notes"))

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Notes .*disk full/,
    )
    expect(entry("Notes")).toBeTruthy()

    full = false
    await user.click(await removeButton("Notes"))
    expect(entry("Notes")).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("is not offered by a client with one fixed vault", async () => {
    render(
      <App client={fakeClient({}, [notes])} pickVault={picks("/unused")} />,
    )

    await screen.findByRole("list", { name: "Recent vaults" })
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull()
  })
})

const unsaved = () => screen.queryByText(/Notes .*disk full/)

describe("When the device cannot save which vault is open", () => {
  const notes: VaultRef = { kind: "folder", path: "/home/me/Notes" }
  const vaults = { "/home/me/Notes": { "Ideas.typ": "" } }

  it("opens the vault and says so, until opening it is saved", async () => {
    const user = userEvent.setup()
    const client = fakeClient(vaults, [notes])
    const { openVault } = client
    let full = true
    client.openVault = async (vault) => {
      await openVault(vault)
      return full ? "disk full" : undefined
    }
    render(<App client={client} pickVault={picks("/home/me/Notes")} />)

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    await user.click(await screen.findByRole("button", { name: "Ideas" }))
    expect(unsaved()).toBeTruthy()

    full = false
    await user.click(screen.getByRole("button", { name: "Switch vault" }))
    await user.click(
      await screen.findByRole("button", { name: "Open folder…" }),
    )
    await screen.findByRole("button", { name: "Ideas" })
    expect(unsaved()).toBeNull()
  })

  it("stops saying so once the vault is off the list", async () => {
    const user = userEvent.setup()
    const client = Object.assign(fakeClient(vaults, [notes]), {
      removeRecentVault: async () => {},
    })
    const { openVault } = client
    client.openVault = async (vault) => {
      await openVault(vault)
      return "disk full"
    }
    render(<App client={client} pickVault={picks("/home/me/Notes")} />)
    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    await user.click(
      await ribbon().findByRole("button", { name: "Switch vault" }),
    )
    expect(await screen.findByText(/Notes .*disk full/)).toBeTruthy()

    await user.click(await removeButton("Notes"))

    await waitFor(() => expect(unsaved()).toBeNull())
  })
})
