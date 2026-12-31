import { EditorView } from "@codemirror/view"
import type { WindowHost, WindowPlace } from "@rocky/client"
import { createTauriWindows, type TauriEvents } from "@rocky/client/windows"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { App, joinMain } from "../index.ts"
import { savedWindows } from "../layout-persist.ts"
import { layOutWindow } from "../test-drag.ts"
import { openInNewTab } from "../test-tools.ts"
import { memoryVault } from "../test-vault.ts"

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

/** The desktop shell, with each of the app's windows in one test page. */
function desktop(vault: Vault) {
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
    const heard: (() => void)[] = []
    const host = await createTauriWindows(
      (async (command: string, args?: Record<string, unknown>) => {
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
  }
}

type Desktop = ReturnType<typeof desktop>

const main = (shell: Desktop) => shell.page("main")
const tree = (shell: Desktop) =>
  within(main(shell).getByRole("navigation", { name: "Vault" }))

async function start(vault: Vault) {
  const shell = desktop(vault)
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

async function withTwo(vault: Vault) {
  const { shell, user } = await start(vault)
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
