import type { Client, WindowFrame, WindowHost } from "@rocky/client"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

function fakeWindow(frame: WindowFrame) {
  let next = frame
  const watchers = new Set<(maximized: boolean) => void>()
  const host = {
    frame,
    get nextFrame() {
      return next
    },
    chooseFrame: vi.fn<WindowHost["chooseFrame"]>(async (chosen) => {
      next = chosen
    }),
    restart: vi.fn<WindowHost["restart"]>(async () => {}),
    minimize: vi.fn<WindowHost["minimize"]>(async () => {}),
    toggleMaximize: vi.fn<WindowHost["toggleMaximize"]>(async () => {}),
    close: vi.fn<WindowHost["close"]>(async () => {}),
    watchClose: () => () => {},
    watchMaximized(onChange) {
      watchers.add(onChange)
      onChange(false)
      return () => void watchers.delete(onChange)
    },
  } satisfies WindowHost
  const maximize = (maximized: boolean) =>
    act(() => {
      for (const watcher of watchers) watcher(maximized)
    })
  return { host, maximize }
}

const client = {
  openVault: async () => {},
  tree: async () => ({ name: "", path: "", kind: "folder", children: [] }),
  recentVaults: async () => [],
  hasSettings: async () => true,
  readSettings: async () => ({
    ignore: [],
    noteNameCollisions: "warn",
    linkTarget: "shortest",
    doubleBracket: false,
    snippets: [],
    enabledPlugins: [],
  }),
  listSnippets: async () => [],
  clearText: async () => {},
  readLayout: async () => null,
  writeLayout: async () => {},
  onVaultChange: () => () => {},
  dispose: () => {},
} as unknown as Client

const controls = () => screen.queryByRole("region", { name: "Window" })
const button = (name: string) => screen.getByRole("button", { name })

async function openAppearance(host?: WindowHost) {
  const user = userEvent.setup()
  render(
    <App
      initialTheme="light"
      client={client}
      platform="desktop"
      appWindow={host}
      pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
    />,
  )
  await user.click(button("Open folder…"))
  await user.click(
    await screen.findByRole("button", { name: "Workspace settings" }),
  )
  const dialog = within(
    await screen.findByRole("dialog", { name: "Workspace settings" }),
  )
  await dialog.findByRole("tab", { name: "General" })
  return { user, dialog }
}

describe("the window's frame", () => {
  it("is the app's own buttons when the title bar is hidden", async () => {
    const { host, maximize } = fakeWindow("hidden")
    const user = userEvent.setup()
    render(<App initialTheme="light" appWindow={host} />)
    expect(document.querySelector("[data-title-bar]")).toBeNull()
    await user.click(button("Minimize"))
    expect(host.minimize).toHaveBeenCalledOnce()
    await user.click(button("Maximize"))
    expect(host.toggleMaximize).toHaveBeenCalledOnce()
    maximize(true)
    expect(button("Restore")).toBeTruthy()
    await user.click(button("Close"))
    await waitFor(() => expect(host.close).toHaveBeenCalledOnce())
  })

  it("moves by the row of tabs when the title bar is hidden", () => {
    const { host } = fakeWindow("hidden")
    render(<App initialTheme="light" appWindow={host} />)
    const strip = document.querySelector("[data-strip]")
    expect(strip?.getAttribute("data-tauri-drag-region")).toBe("deep")
  })

  it("has a title bar with the open tab's name in Rocky's frame", () => {
    const { host } = fakeWindow("rocky")
    render(<App initialTheme="light" appWindow={host} />)
    const bar = document.querySelector<HTMLElement>("[data-title-bar]")
    expect(bar?.textContent).toContain("Welcome to Rocky - Rocky")
    expect(bar?.contains(controls())).toBe(true)
    // The title bar moves the window; the tabs do not.
    const strip = document.querySelector("[data-strip]")
    expect(strip?.hasAttribute("data-tauri-drag-region")).toBe(false)
  })

  it("is left to the desktop in the native frame, and to the browser", () => {
    render(<App initialTheme="light" appWindow={fakeWindow("native").host} />)
    expect(controls()).toBeNull()
    expect(document.querySelector("[data-tauri-drag-region]")).toBeNull()
    cleanup()
    render(<App initialTheme="light" />)
    expect(controls()).toBeNull()
  })

  it("is chosen in the settings, and changes with a restart", async () => {
    const { host } = fakeWindow("hidden")
    const { user, dialog } = await openAppearance(host)
    await user.click(dialog.getByRole("tab", { name: "Appearance" }))
    expect(dialog.queryByRole("button", { name: "Restart now" })).toBeNull()
    await user.click(dialog.getByRole("radio", { name: /^Native frame/ }))
    expect(host.chooseFrame).toHaveBeenCalledWith("native")
    await user.click(dialog.getByRole("button", { name: "Restart now" }))
    await waitFor(() => expect(host.restart).toHaveBeenCalledOnce())
  })

  it("goes back to the saved choice when a new one cannot be saved", async () => {
    const { host } = fakeWindow("hidden")
    host.chooseFrame.mockRejectedValueOnce("disk full")
    const { user, dialog } = await openAppearance(host)
    await user.click(dialog.getByRole("tab", { name: "Appearance" }))
    await user.click(dialog.getByRole("radio", { name: /^Rocky frame/ }))
    expect((await dialog.findByRole("alert")).textContent).toContain(
      "disk full",
    )
    expect(
      dialog.getByRole<HTMLInputElement>("radio", { name: /^Hidden/ }).checked,
    ).toBe(true)
  })

  it("has no setting where the app has no window of its own", async () => {
    const { dialog } = await openAppearance()
    expect(dialog.queryByRole("tab", { name: "Appearance" })).toBeNull()
  })
})
