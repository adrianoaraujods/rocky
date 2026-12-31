import { undo } from "@codemirror/commands"
import { EditorView } from "@codemirror/view"
import type {
  TerminalHost,
  TerminalListener,
  TerminalSession,
  WindowHost,
  WindowPlace,
} from "@rocky/client"
import { createTauriWindows, type TauriEvents } from "@rocky/client/windows"
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { savedWindows } from "../layout-persist.ts"
import { dragTab, layOutWindow, pickUp, pointOf } from "../test-drag.ts"
import { openInNewTab } from "../test-tools.ts"
import { memoryVault } from "../test-vault.ts"
import { FakeTerminal } from "../test-xterm.ts"

vi.mock("@xterm/xterm", async () => ({
  Terminal: (await import("../test-xterm.ts")).FakeTerminal,
}))
vi.mock("@xterm/addon-fit", async () => ({
  FitAddon: (await import("../test-xterm.ts")).FakeFitAddon,
}))
vi.mock("@xterm/addon-serialize", async () => ({
  SerializeAddon: (await import("../test-xterm.ts")).FakeSerializeAddon,
}))

const { App, joinMain } = await import("../index.ts")

// Whole flows through several apps take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => layOutWindow())
afterEach(cleanup)

const textRect = new DOMRect(0, 0, 10, 20)
Object.defineProperties(Range.prototype, {
  getBoundingClientRect: { configurable: true, value: () => textRect },
  getClientRects: { configurable: true, value: () => [textRect] },
})

type Vault = ReturnType<typeof memoryVault>
type User = ReturnType<typeof userEvent.setup>

/** The shell's terminals, which a window can take from another. */
function shells() {
  const all: { options: TerminalListener; closed: number }[] = []
  const host: TerminalHost = {
    async open(options) {
      const id = all.push({ options, closed: 0 }) - 1
      return session(id)
    },
    async take(id, options) {
      all[id].options = options
      return session(id)
    },
  }
  const session = (id: number): TerminalSession => ({
    id,
    write: async () => {},
    resize: async () => {},
    release: async () => {},
    close: async () => {
      all[id].closed += 1
    },
  })
  return { all, host }
}

/** What waits for `open` goes on after `let`. */
function gate() {
  let go!: () => void
  const open = new Promise<void>((resolve) => {
    go = resolve
  })
  return { open, let: () => go() }
}

/** How far apart the windows are; each is 1280 pixels wide. */
const APART = 1280

/** The desktop shell, with each of the app's windows in one test page. */
function desktop(vault: Vault, terminals?: TerminalHost) {
  /** Whether the desktop itself drags what leaves a window, as on Wayland. */
  let wayland = false
  let endDrag: ((outcome: "taken" | "outside") => void) | undefined
  /** The names of all windows, which are side by side, `APART` from each other. */
  const row: string[] = []
  const handlers = new Map<string, Set<(event: { payload: unknown }) => void>>()
  const events: TauriEvents = {
    async emit(event, payload) {
      const all = [...(handlers.get(event) ?? [])]
      act(() => {
        for (const handler of all)
          handler({ payload: structuredClone(payload) })
      })
    },
    async listen(event, handler) {
      const all = handlers.get(event) ?? new Set()
      handlers.set(event, all.add(handler))
      return () => void all.delete(handler)
    },
  }
  const pages = new Map<
    string,
    { container: HTMLElement; close: () => void; askToClose: () => void }
  >()
  const listening = new Set<string>()
  const focused = vi.fn<(name: string) => void>()
  const opened: { name: string; place?: WindowPlace }[] = []
  /** What a new window waits for as it runs that command. */
  const slow = new Map<string, Promise<void>>()

  async function gone(name: string) {
    const page = pages.get(name)
    if (!page) return
    pages.delete(name)
    listening.delete(name)
    page.close()
    if (name === "main") for (const other of pages.keys()) await gone(other)
    else await events.emit("window-closed", name)
  }

  async function open(name: string) {
    row.push(name)
    const heard: (() => void)[] = []
    const host = await createTauriWindows(
      (async (command: string, args?: Record<string, unknown>) => {
        if (name !== "main") await slow.get(command)
        switch (command) {
          case "window_listens":
            listening.add(name)
            return undefined
          case "other_windows":
            return [...listening].filter((one) => one !== name)
          case "open_window": {
            const place = args?.place as WindowPlace | undefined
            opened.push({ name: args?.name as string, place })
            void open(args?.name as string)
            return undefined
          }
          case "close_window":
            return gone(args?.name as string)
          case "show_window":
            return focused(name)
          case "drags_by_desktop":
            return wayland
          case "drag_tab":
            return new Promise((resolve) => {
              endDrag = resolve
            })
          case "pointed_at": {
            const x = row.indexOf(name) * APART + (args?.x as number)
            const y = args?.y as number
            const at = Math.floor(x / APART)
            const there = pages.has(row[at]) && y < window.innerHeight
            return there
              ? { window: row[at], x: x - at * APART, y }
              : { window: null, x, y }
          }
          case "window_place":
            return { width: 700, height: 500, maximized: false }
        }
        throw new Error(command)
      }) as never,
      {
        label: name,
        onMoved: async () => () => {},
        onResized: async () => () => {},
      },
      {
        emit: events.emit,
        async listen(event, handler) {
          const stop = await events.listen(event, handler)
          heard.push(stop)
          return stop
        },
      },
    )
    const windows = await joinMain(host)
    if (!windows) return
    const asked = new Set<() => void>()
    const appWindow: WindowHost = {
      frame: "native",
      nextFrame: "native",
      chooseFrame: async () => {},
      zoom: 1,
      setZoom: async () => {},
      watchZoom: () => () => {},
      restart: async () => {},
      minimize: async () => {},
      toggleMaximize: async () => {},
      close: () => gone(name),
      watchClose(onAsk) {
        asked.add(onAsk)
        return () => void asked.delete(onAsk)
      },
      watchMaximized: () => () => {},
    }
    const { container, unmount } = render(
      <App
        client={vault.client}
        platform="desktop"
        pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
        appWindow={appWindow}
        terminals={terminals}
        windows={windows}
      />,
    )
    pages.set(name, {
      container,
      close() {
        for (const stop of heard) stop()
        unmount()
      },
      askToClose: () => act(() => asked.forEach((ask) => ask())),
    })
  }

  const beside = () => [...pages.keys()].filter((name) => name !== "main")
  return {
    focused,
    opened,
    slow,
    beside,
    startMain: () => open("main"),
    page(name: string) {
      const page = pages.get(name)
      if (!page) throw new Error(`no window ${name}`)
      return { ...page, ...within(page.container) }
    },
    /** The windows beside the main one, once there are `count`. */
    async windows(count: number) {
      await waitFor(() => expect(beside()).toHaveLength(count))
      return beside().map((name) => {
        const page = pages.get(name)
        if (!page) throw new Error(`no window ${name}`)
        return { name, ...page, ...within(page.container) }
      })
    },
    isOpen: () => pages.has("main"),
    onWayland: () => (wayland = true),
    /** Whether the desktop drags something; `endDrag` lets go of it. */
    drags: () => endDrag !== undefined,
    async endDrag(outcome: "taken" | "outside") {
      await act(async () => endDrag?.(outcome))
      endDrag = undefined
    },
  }
}

type Desktop = ReturnType<typeof desktop>

const main = (shell: Desktop) => shell.page("main")
const tree = (shell: Desktop) =>
  within(main(shell).getByRole("navigation", { name: "Vault" }))

async function start(
  vault: Vault,
  terminals?: TerminalHost,
  shell = desktop(vault, terminals),
) {
  const user = userEvent.setup()
  await shell.startMain()
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
  return { shell, user }
}

async function openInWindow(user: User, element: Element) {
  await user.pointer({ keys: "[MouseRight]", target: element })
  await user.click(
    await screen.findByRole("menuitem", { name: "Open in new window" }),
  )
}

async function editorIn(
  { container }: { container: HTMLElement },
  text: string,
): Promise<EditorView> {
  return waitFor(() => {
    const found = [...container.querySelectorAll<HTMLElement>(".cm-editor")]
      .flatMap((dom) => EditorView.findFromDOM(dom) ?? [])
      .find((view) => view.state.doc.toString().includes(text))
    if (!found) throw new Error(`no editor holds ${text}`)
    return found
  })
}

const insert = (view: EditorView, at: number, text: string) =>
  act(() =>
    view.dispatch({
      changes: { from: at, insert: text },
      userEvent: "input.type",
    }),
  )

const tabsIn = (page: { queryAllByRole: typeof screen.queryAllByRole }) =>
  page.queryAllByRole("tab").map((tab) => tab.textContent)

describe("a file opened in a new window", () => {
  it("shows there alone, with neither ribbon nor sidebars", async () => {
    const vault = memoryVault({ "Plan.md": "the plan\n", "Home.md": "home\n" })
    const { shell, user } = await start(vault)
    await openInWindow(user, tree(shell).getByRole("button", { name: "Plan" }))
    const [beside] = await shell.windows(1)
    await editorIn(beside, "the plan")
    expect(tabsIn(beside)).toEqual(["Plan.md"])
    expect(beside.queryByRole("region", { name: "Ribbon" })).toBeNull()
    expect(beside.queryByRole("navigation", { name: "Vault" })).toBeNull()
    expect(tabsIn(main(shell))).not.toContain("Plan.md")
  })

  it("is not offered where the app has one window", async () => {
    const vault = memoryVault({ "Plan.md": "the plan\n" })
    const user = userEvent.setup()
    render(
      <App
        client={vault.client}
        pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
      />,
    )
    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    const row = await screen.findByRole("button", { name: "Plan" })
    await user.pointer({ keys: "[MouseRight]", target: row })
    expect(
      await screen.findByRole("menuitem", { name: "Open in new tab" }),
    ).toBeTruthy()
    expect(
      screen.queryByRole("menuitem", { name: "Open in new window" }),
    ).toBeNull()
  })

  it("keeps the edits made in both windows at the same time", async () => {
    const vault = memoryVault({ "Plan.md": "one\ntwo\n" })
    const { shell, user } = await start(vault)
    const row = tree(shell).getByRole("button", { name: "Plan" })
    await openInWindow(user, row)
    await openInNewTab(user, row)
    const [beside] = await shell.windows(1)
    const here = await editorIn(main(shell), "one")
    const there = await editorIn(beside, "one")
    insert(here, 3, " here")
    insert(there, 7, " there")
    const both = "one here\ntwo there\n"
    await waitFor(() => expect(vault.files["Plan.md"]).toBe(both), {
      timeout: 5000,
    })
    await waitFor(() => {
      expect(here.state.doc.toString()).toBe(both)
      expect(there.state.doc.toString()).toBe(both)
    })
  })

  it("follows a rename made in the main window, with its unsaved edit", async () => {
    const vault = memoryVault({ "Plan.md": "one\n" })
    const { shell, user } = await start(vault)
    await openInWindow(user, tree(shell).getByRole("button", { name: "Plan" }))
    const [beside] = await shell.windows(1)
    const view = await editorIn(beside, "one")
    vault.before.rename = () => insert(view, 3, " typed")
    await user.click(tree(shell).getByRole("button", { name: "Rename Plan" }))
    const field = tree(shell).getByRole("textbox", { name: /New name/ })
    await user.clear(field)
    await user.type(field, "Ideas{Enter}")
    await waitFor(() => expect(tabsIn(beside)).toEqual(["Ideas.md"]))
    await waitFor(
      () => expect(vault.files).toEqual({ "Ideas.md": "one typed\n" }),
      { timeout: 5000 },
    )
  })

  it.each([
    { when: "before it listens", command: "window_listens" },
    { when: "before it has joined", command: "drags_by_desktop" },
  ])(
    "shows the file where a rename made $when took it",
    async ({ command }) => {
      const vault = memoryVault({ "Plan.md": "one\n" })
      const { shell, user } = await start(vault)
      const opens = gate()
      const renames = gate()
      shell.slow.set(command, opens.open)
      vault.before.rename = () => renames.open
      const row = tree(shell).getByRole("button", { name: "Plan" })
      await openInWindow(user, row)
      await waitFor(() => expect(shell.opened).toHaveLength(1))
      await user.click(tree(shell).getByRole("button", { name: "Rename Plan" }))
      const field = tree(shell).getByRole("textbox", { name: /New name/ })
      await user.clear(field)
      await user.type(field, "Ideas{Enter}")
      // It joins while the file moves.
      await act(async () => opens.let())
      await act(async () => {})
      await act(async () => renames.let())
      const [beside] = await shell.windows(1)
      const view = await editorIn(beside, "one")
      expect(tabsIn(beside)).toEqual(["Ideas.md"])
      insert(view, 3, " typed")
      await waitFor(
        () => expect(vault.files).toEqual({ "Ideas.md": "one typed\n" }),
        { timeout: 5000 },
      )
      // The next move has its turn.
      await user.click(
        await tree(shell).findByRole("button", { name: "Rename Ideas" }),
      )
      await user.type(
        tree(shell).getByRole("textbox", { name: /New name/ }),
        " 2{Enter}",
      )
      await waitFor(() => expect(tabsIn(beside)).toEqual(["Ideas 2.md"]))
    },
  )

  it("opens where a rename under way takes the file", async () => {
    const vault = memoryVault({ "Work/Plan.md": "one\n" })
    const { shell, user } = await start(vault)
    const renames = gate()
    vault.before.rename = () => renames.open
    await user.click(tree(shell).getByRole("button", { name: "Work" }))
    const row = await tree(shell).findByRole("button", { name: "Plan" })
    await user.click(tree(shell).getByRole("button", { name: "Rename Work" }))
    const field = tree(shell).getByRole("textbox", { name: /New name/ })
    await user.clear(field)
    await user.type(field, "Home{Enter}")
    await openInWindow(user, row)
    await act(async () => renames.let())
    const [beside] = await shell.windows(1)
    await editorIn(beside, "one")
    expect(vault.files).toEqual({ "Home/Plan.md": "one\n" })
  })

  it("follows its links itself, and has the main one show it in the tree", async () => {
    const vault = memoryVault({
      "Plan.md": "one\n\n[[Home]]\n",
      "Home.md": "home\n",
    })
    vault.client.resolveLink = async () => ({
      status: "resolved",
      path: "Home.md",
      heading: null,
    })
    const { shell, user } = await start(vault)
    await openInWindow(user, tree(shell).getByRole("button", { name: "Plan" }))
    const [beside] = await shell.windows(1)
    const link = await waitFor(() => {
      const found =
        beside.container.querySelector<HTMLElement>("[data-link-state]")
      if (!found) throw new Error("no link")
      return found
    })
    await user.click(link)
    await waitFor(() => expect(tabsIn(beside)).toContain("Home.md"))
    expect(tabsIn(main(shell))).not.toContain("Home.md")

    expect(shell.focused).not.toHaveBeenCalled()
    await user.click(await beside.findByRole("button", { name: "Home.md" }))
    await waitFor(() =>
      expect(shell.focused).toHaveBeenCalledExactlyOnceWith("main"),
    )
  })

  it("keeps a file from being moved while it cannot be saved", async () => {
    const vault = memoryVault({ "Plan.md": "one\n" })
    const { shell, user } = await start(vault)
    const row = tree(shell).getByRole("button", { name: "Plan" })
    await openInWindow(user, row)
    const [beside] = await shell.windows(1)
    const view = await editorIn(beside, "one")
    vault.failing.add("Plan.md")
    insert(view, 3, " typed")
    await user.pointer({ keys: "[MouseRight]", target: row })
    await user.click(await screen.findByRole("menuitem", { name: /a copy/ }))
    expect(
      await tree(shell).findByText(/Plan could not be copied.*disk full/),
    ).toBeTruthy()
    expect(vault.files["Plan 1.md"]).toBeUndefined()
  })

  it("closes with its last tab, and is not in the layout any more", async () => {
    const vault = memoryVault({ "Plan.md": "one\n" })
    const { shell, user } = await start(vault)
    await openInWindow(user, tree(shell).getByRole("button", { name: "Plan" }))
    const [beside] = await shell.windows(1)
    await editorIn(beside, "one")
    await waitFor(() => expect(savedWindows(vault.layout())).toHaveLength(1))
    await user.click(beside.getByRole("button", { name: /^Close Plan/ }))
    await shell.windows(0)
    expect(shell.isOpen()).toBe(true)
    await waitFor(() => expect(savedWindows(vault.layout())).toEqual([]))
  })
})

const files = () => ({ "Plan.md": "one\n", "Home.md": "home\n" })

async function withTwo(vault: Vault, on = desktop(vault)) {
  const { shell, user } = await start(vault, undefined, on)
  for (const name of ["Plan", "Home"])
    await openInWindow(user, tree(shell).getByRole("button", { name }))
  const windows = await shell.windows(2)
  const views = [
    await editorIn(windows[0], "one"),
    await editorIn(windows[1], "home"),
  ]
  return { shell, user, windows, views }
}

describe("the windows of a vault", () => {
  it("save as the main one closes, and come back with the vault", async () => {
    const vault = memoryVault(files())
    const { shell, views } = await withTwo(vault)
    insert(views[0], 3, " typed")
    main(shell).askToClose()
    await waitFor(() => expect(shell.isOpen()).toBe(false))
    expect(shell.beside()).toEqual([])
    expect(vault.files["Plan.md"]).toBe("one typed\n")

    // A file that is gone takes no window with it.
    delete vault.files["Home.md"]
    const { shell: again } = await start(vault)
    const back = await again.windows(2)
    await waitFor(() =>
      expect(back.map(tabsIn)).toEqual([["Plan.md"], ["New tab"]]),
    )
    expect(again.opened[0].place).toMatchObject({ width: 700, height: 500 })
  })

  it("ask once, in the main one, for what cannot be saved", async () => {
    const vault = memoryVault(files())
    const { shell, user, views } = await withTwo(vault)
    vault.failing.add("Plan.md")
    insert(views[0], 3, " typed")
    main(shell).askToClose()
    const dialog = await screen.findByRole("dialog", {
      name: "Close without saving?",
    })
    expect(dialog.textContent).toContain("Plan.md could not be saved")
    await user.click(within(dialog).getByRole("button", { name: "Keep open" }))
    expect(shell.beside()).toHaveLength(2)

    main(shell).askToClose()
    await user.click(
      await screen.findByRole("button", { name: "Close anyway" }),
    )
    await waitFor(() => expect(shell.isOpen()).toBe(false))
  })

  it("close as the vault does, and are kept for the next time", async () => {
    const vault = memoryVault(files())
    const { shell, user, views } = await withTwo(vault)
    insert(views[1], 4, " typed")
    await user.click(
      within(main(shell).getByRole("region", { name: "Ribbon" })).getByRole(
        "button",
        { name: "Switch vault" },
      ),
    )
    await shell.windows(0)
    expect(vault.files["Home.md"]).toBe("home typed\n")
    expect(savedWindows(vault.layout())).toHaveLength(2)
    await user.click(
      await screen.findByRole("button", { name: "Open folder…" }),
    )
    await shell.windows(2)
  })
})

type Page = Pick<
  typeof screen,
  "getByRole" | "queryAllByRole" | "findByRole" | "queryByRole"
> & { container: HTMLElement }

async function tabMenu(user: User, page: Page, tab: RegExp) {
  await user.pointer({
    keys: "[MouseRight]",
    target: await page.findByRole("tab", { name: tab }),
  })
}
async function moveTab(user: User, page: Page, tab: RegExp, where: string) {
  await tabMenu(user, page, tab)
  await user.click(await screen.findByRole("menuitem", { name: where }))
}

describe("a tab moved to another window", () => {
  it("goes with its unsaved edit, mode and undo history, and back", async () => {
    const vault = memoryVault(files())
    const { shell, user } = await start(vault)
    const row = tree(shell).getByRole("button", { name: "Plan" })
    await openInNewTab(user, row)
    const here = await editorIn(main(shell), "one")
    await user.click(main(shell).getByRole("button", { name: "Source" }))
    insert(here, 3, " typed")
    await moveTab(user, main(shell), /Plan/, "Move to new window")

    const [beside] = await shell.windows(1)
    const there = await editorIn(beside, "one typed")
    expect(vault.files["Plan.md"]).toBe("one typed\n")
    expect(tabsIn(beside)).toEqual(["Plan.md"])
    await waitFor(() => expect(tabsIn(main(shell))).not.toContain("Plan.md"))
    expect(beside.getByRole("button", { name: "Source" }).ariaPressed).toBe(
      "true",
    )
    act(() => void undo(there))
    expect(there.state.doc.toString()).toBe("one\n")

    await moveTab(user, beside, /Plan/, "Move to main window")
    await waitFor(() => expect(tabsIn(main(shell))).toContain("Plan.md"))
    // It was the window's last one.
    await shell.windows(0)
    await waitFor(() => expect(vault.files["Plan.md"]).toBe("one\n"))
    expect(shell.focused).toHaveBeenLastCalledWith("main")
  })

  it("stays when its edit cannot be saved", async () => {
    const vault = memoryVault(files())
    const { shell, user } = await start(vault)
    await openInNewTab(user, tree(shell).getByRole("button", { name: "Plan" }))
    vault.failing.add("Plan.md")
    insert(await editorIn(main(shell), "one"), 3, " typed")
    await moveTab(user, main(shell), /Plan/, "Move to new window")
    expect(
      await screen.findByText(/Plan.md could not be moved: .*disk full/),
    ).toBeTruthy()
    expect(shell.beside()).toEqual([])
    await editorIn(main(shell), "one typed")
  })

  it("stays when the other window cannot show it", async () => {
    const vault = memoryVault(files())
    const { shell, user, windows, views } = await withTwo(vault)
    // What shows in the main window has its place, and cannot go.
    await user.click(tree(shell).getByRole("button", { name: "Home" }))
    vault.failing.add("Home.md")
    insert(await editorIn(main(shell), "home"), 4, " typed")
    await moveTab(user, windows[0], /Plan/, "Move to main window")
    await waitFor(() =>
      expect(windows[0].container.textContent).toContain(
        "Plan.md could not be moved",
      ),
    )
    expect(tabsIn(windows[0])).toEqual(["Plan.md"])
    expect(tabsIn(main(shell))).not.toContain("Plan.md")
    expect(views[0].dom.isConnected).toBe(true)
  })

  it("keeps the shell of a terminal", async () => {
    const vault = memoryVault(files())
    const settings = await vault.client.readSettings()
    await vault.client.writeSettings({
      ...settings,
      enabledPlugins: [...(settings.enabledPlugins ?? []), "terminal"],
    })
    const { all, host } = shells()
    const { shell, user } = await start(vault, host)
    await user.keyboard("{Control>}{Shift>}t{/Shift}{/Control}")
    await waitFor(() => expect(all).toHaveLength(1))
    act(() => all[0].options.onData(new TextEncoder().encode("$ ")))
    await moveTab(user, main(shell), /Terminal/, "Move to new window")
    const [beside] = await shell.windows(1)
    await waitFor(() => expect(tabsIn(beside)).toEqual(["Terminal"]))
    await waitFor(() => expect(tabsIn(main(shell))).not.toContain("Terminal"))
    act(() => all[0].options.onData(new TextEncoder().encode("ls")))
    expect(all).toMatchObject([{ closed: 0 }])
    const { instances } = FakeTerminal
    expect(instances.map((one) => one.disposed)).toEqual([true, false])
    expect(instances[1].text).toBe("$ ls")
    await user.click(beside.getByRole("button", { name: "Close Terminal" }))
    await waitFor(() => expect(all[0].closed).toBe(1))
  })

  it("says why a tab stays", async () => {
    const vault = memoryVault(files())
    const { shell, user, windows } = await withTwo(vault)
    const reasonFor = async (name: string) => {
      const item = await screen.findByRole("menuitem", { name })
      expect(item.ariaDisabled).toBe("true")
      await user.keyboard("{Escape}")
    }
    await tabMenu(user, windows[0], /Plan/)
    await reasonFor("Move to new window")
    await tabMenu(user, main(shell), /Files/)
    expect(
      screen.queryByRole("menuitem", { name: "Move to main window" }),
    ).toBeNull()
    await reasonFor("Move to new window")
  })
})

/** A point of `page`, as the window before it, or `by` further, counts it. */
const from = ({ x, y }: { x: number; y: number }, by = 1) => ({
  x: x + by * APART,
  y,
})
const panelOf = (page: Page) => page.getByRole("region", { name: "Panel 1" })
const drawn = ({ container }: Page) =>
  container.querySelector("[data-tab-drop-label]")?.textContent
const tabIn = (page: Page, name: RegExp) => page.getByRole("tab", { name })

describe("the menu of a tab in another window", () => {
  it("renames and deletes its file through the main one", async () => {
    const vault = memoryVault({ "Plan.md": "one\n", "Home.md": "home\n" })
    const { shell, user } = await start(vault)
    await openInWindow(user, tree(shell).getByRole("button", { name: "Plan" }))
    const [beside] = await shell.windows(1)
    await moveTab(user, beside, /^Plan/, "Rename…")
    expect(shell.focused).toHaveBeenCalledExactlyOnceWith("main")
    const field = await tree(shell).findByRole("textbox", {
      name: "New name for Plan",
    })
    await user.clear(field)
    await user.type(field, "Trip{Enter}")
    await waitFor(() => expect(tabsIn(beside)).toEqual(["Trip.md"]))

    // It could not, which the main window comes forward to tell.
    const { trash } = vault.client
    vault.client.trash = async () => {
      throw new Error("disk full")
    }
    await moveTab(user, beside, /^Trip/, "Delete file")
    await waitFor(() => expect(shell.focused).toHaveBeenCalledTimes(2))
    expect(tabsIn(beside)).toEqual(["Trip.md"])

    vault.client.trash = trash
    await moveTab(user, beside, /^Trip/, "Delete file")
    await waitFor(() => expect(vault.files).toEqual({ "Home.md": "home\n" }))
    await shell.windows(0)
    expect(shell.focused).toHaveBeenCalledTimes(2)
  })
})

describe("a tab dragged to another window", () => {
  it("lands on a strip, or on the side of a panel", async () => {
    const vault = memoryVault({ ...files(), "Third.md": "third\n" })
    const { shell, user, windows } = await withTwo(vault)
    const [plan, home] = windows
    const row = tree(shell).getByRole("button", { name: "Third" })
    await openInNewTab(user, row)
    await editorIn(main(shell), "third")

    const strip = panelOf(plan).querySelector<HTMLElement>("[data-strip]")!
    let held = pickUp(tabIn(main(shell), /Third/))
    let at = from(pointOf({ strip, index: 0 }))
    held.move(at.x, at.y)
    await waitFor(() => expect(drawn(plan)).toBe("Move here"))
    held.drop()
    await waitFor(() => expect(tabsIn(plan)).toEqual(["Third.md", "Plan.md"]))
    await waitFor(() => expect(tabsIn(main(shell))).not.toContain("Third.md"))
    expect(drawn(plan)).toBeUndefined()
    expect(shell.focused).toHaveBeenLastCalledWith(plan.name)

    held = pickUp(tabIn(plan, /Third/))
    at = from(pointOf({ panel: panelOf(home), at: "right" }))
    held.move(at.x, at.y)
    await waitFor(() => expect(drawn(home)).toBe("Split right"))
    held.drop()
    const second = await home.findByRole("region", { name: "Panel 2" })
    expect(tabsIn(within(second))).toEqual(["Third.md"])
    await waitFor(() => expect(tabsIn(plan)).toEqual(["Plan.md"]))
  })

  it("gets a window of its own outside all of them", async () => {
    const vault = memoryVault(files())
    const { shell, user } = await start(vault)
    await openInNewTab(user, tree(shell).getByRole("button", { name: "Plan" }))
    const held = pickUp(tabIn(main(shell), /Plan/))
    held.move(300, 900)
    // The window loses the focus as the pointer leaves it.
    fireEvent.blur(window)
    held.drop()
    const [beside] = await shell.windows(1)
    await waitFor(() => expect(tabsIn(beside)).toEqual(["Plan.md"]))
    expect(shell.opened[0].place).toMatchObject({ x: 220, y: 880 })
    // The only tab of a window has one already.
    const alone = pickUp(tabIn(beside, /Plan/))
    alone.move(300, 900)
    alone.drop()
    await act(async () => {})
    expect(shell.opened).toHaveLength(1)
    expect(tabsIn(beside)).toEqual(["Plan.md"])
  })

  it("stays when the drag is cancelled there, as a tool always does", async () => {
    const vault = memoryVault(files())
    const { shell, windows } = await withTwo(vault)
    const [plan, home] = windows
    const held = pickUp(tabIn(plan, /Plan/))
    const at = from(pointOf({ panel: panelOf(home), at: "centre" }))
    held.move(at.x, at.y)
    await waitFor(() => expect(drawn(home)).toBe("Move here"))
    fireEvent.keyDown(window, { key: "Escape" })
    await waitFor(() => expect(drawn(home)).toBeUndefined())
    held.drop()

    const tool = pickUp(tabIn(main(shell), /Files/))
    tool.move(300, 900)
    tool.drop()
    await act(async () => {})
    expect(windows.map(tabsIn)).toEqual([["Plan.md"], ["Home.md"]])
    expect(shell.beside()).toHaveLength(2)
  })

  it("makes no sidebar in a window without them", async () => {
    const vault = memoryVault(files())
    const { windows } = await withTwo(vault)
    const [plan] = windows
    dragTab(tabIn(plan, /Plan/), { edge: "right" })
    expect(plan.container.querySelector('[data-zone="right"]')).toBeNull()
  })
})

/** What the desktop tells the page it is over. */
function pointer(
  type: "dragOver" | "drop",
  page: Page,
  { x, y }: { x: number; y: number },
) {
  const event = createEvent[type](panelOf(page))
  Object.defineProperties(event, {
    clientX: { value: x },
    clientY: { value: y },
  })
  fireEvent(panelOf(page), event)
  return event.defaultPrevented
}
async function dragging() {
  const vault = memoryVault(files())
  const on = desktop(vault)
  on.onWayland()
  const { shell, windows } = await withTwo(vault, on)
  const [plan, home] = windows
  const held = pickUp(tabIn(plan, /Plan/))
  expect(shell.drags()).toBe(false)
  held.move(-5, 300)
  await waitFor(() => expect(shell.drags()).toBe(true))
  await waitFor(() =>
    expect(
      home.container.querySelector("[data-tab-drag-overlay]"),
    ).toBeTruthy(),
  )
  return { shell, plan, home, windows }
}

describe("a tab dragged by the desktop, on Wayland", () => {
  it("lands where the window under the pointer shows it", async () => {
    const { shell, home } = await dragging()
    const at = pointOf({ panel: panelOf(home), at: "left" })
    expect(pointer("dragOver", home, at)).toBe(true)
    await waitFor(() => expect(drawn(home)).toBe("Split left"))
    // The shell may hear of the end first.
    await shell.endDrag("taken")
    pointer("drop", home, at)
    await waitFor(() => expect(tabsIn(home)).toEqual(["Plan.md", "Home.md"]))
    // It was the last tab of its window.
    await shell.windows(1)
    expect(drawn(home)).toBeUndefined()
  })

  it("stays when it comes back, or is let go where it was", async () => {
    const { shell, plan, windows } = await dragging()
    const at = pointOf({ panel: panelOf(plan), at: "centre" })
    pointer("dragOver", plan, at)
    pointer("drop", plan, at)
    await shell.endDrag("taken")
    expect(windows.map(tabsIn)).toEqual([["Plan.md"], ["Home.md"]])
    expect(shell.beside()).toHaveLength(2)
  })

  it("can be dragged again, though its page never saw the button go up", async () => {
    const { shell, plan } = await dragging()
    const at = pointOf({ panel: panelOf(plan), at: "centre" })
    pointer("drop", plan, at)
    await shell.endDrag("taken")
    expect(shell.drags()).toBe(false)
    const tab = tabIn(plan, /Plan/)
    const { x, y } = tab.getBoundingClientRect()
    // WebKit gives no `pointerdown` then.
    const press = { button: 0, buttons: 1, clientX: x + 10, clientY: y + 10 }
    const mouse = { ...press, pointerId: 1, pointerType: "mouse" }
    fireEvent.mouseDown(tab, press)
    fireEvent.pointerMove(tab, { ...mouse, clientX: x + 20 })
    fireEvent.pointerMove(tab, { ...mouse, clientX: -5 })
    await waitFor(() => expect(shell.drags()).toBe(true))
  })
})
