import type { Client, WorkspaceSettings } from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { WorkspaceSettingsPanel } from "./workspace-settings.tsx"

afterEach(cleanup)

const field = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name })
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name })

async function setup(
  own: Partial<WorkspaceSettings> = {},
  offersCommand?: (runs: string) => boolean,
) {
  let settings = { ignore: [], snippets: [], ...own } as WorkspaceSettings
  const client = {
    readSettings: async () => settings,
    listSnippets: async () => [],
    writeSettings: async (next: WorkspaceSettings) => {
      settings = next
    },
  } as unknown as Client
  render(
    <WorkspaceSettingsPanel client={client} offersCommand={offersCommand} />,
  )
  const user = userEvent.setup()
  await user.click(await screen.findByRole("tab", { name: "Shortcuts" }))
  return {
    user,
    saved: () => settings,
    async press(name: string, keys: string) {
      await user.click(field(name))
      await user.keyboard(keys)
    },
  }
}

describe("the Shortcuts tab", () => {
  it("lists every command by plugin, with its shortcut or none", async () => {
    await setup({ enabledPlugins: ["markdown"] })
    expect(field("Quick open").value).toBe("Ctrl+O")
    expect(field("Command palette").value).toBe("Ctrl+P")
    expect(field("Insert link").value).toBe("Ctrl+K")
    expect(field("Rename in the file tree").value).toBe("F2")
    expect(field("Delete in the file tree").value).toBe("Delete")
    expect(field("Show Files").value).toBe("")
    expect(screen.getByRole("group", { name: "Rocky" })).toBeTruthy()
    expect(screen.getByRole("group", { name: /Markdown/ })).toBeTruthy()
  })

  it("leaves out plugins that are off, and what the app cannot do", async () => {
    await setup(
      { enabledPlugins: ["terminal"] },
      (runs) => runs !== "open-file-in-system-app",
    )
    expect(screen.queryByRole("group", { name: /Markdown/ })).toBeNull()
    // On, but it does not run on the web.
    expect(screen.queryByRole("group", { name: "Terminal" })).toBeNull()
    expect(screen.queryByRole("textbox", { name: "Open file…" })).toBeNull()
  })

  it("filters by command and by keys", async () => {
    const { user } = await setup()
    const filter = screen.getByRole("searchbox", { name: "Filter shortcuts" })
    await user.type(filter, "quick")
    expect(screen.getAllByRole("textbox")).toEqual([field("Quick open")])
    await user.clear(filter)
    await user.type(filter, "ctrl+p")
    expect(screen.getAllByRole("textbox")).toEqual([field("Command palette")])
    await user.type(filter, "zzz")
    expect(screen.getByText("No commands found.")).toBeTruthy()
  })

  it("records, removes and resets a shortcut", async () => {
    const { press, user, saved } = await setup()
    await press("Back", "{Alt>}j{/Alt}")
    expect(field("Back").value).toBe("Alt+J")
    await press("Quick open", "{F6}")
    await user.click(button("Remove shortcut: Command palette"))
    expect(field("Command palette").value).toBe("")
    expect(saved().shortcuts).toEqual({
      back: "Alt+J",
      "quick-open": "F6",
      "command-palette": null,
    })
    await user.click(button("Reset shortcut: Command palette"))
    expect(field("Command palette").value).toBe("Ctrl+P")
    await user.click(button("Reset all"))
    expect(field("Quick open").value).toBe("Ctrl+O")
    expect(field("Back").value).toBe("")
    expect(saved()).toEqual({ ignore: [], snippets: [] })
    expect(button("Reset all").disabled).toBe(true)
  })

  it("names the command that has a shortcut, and changes nothing", async () => {
    const { press, user, saved } = await setup()
    await press("Toggle left sidebar", "{Control>}o{/Control}")
    expect(screen.getByRole("alert").textContent).toBe(
      "Ctrl+O is already assigned to Quick open.",
    )
    expect(field("Toggle left sidebar").value).toBe("Ctrl+B")
    expect(saved().shortcuts).toBeUndefined()

    // Once it is free it can be taken, and then not be given back.
    await user.click(button("Remove shortcut: Quick open"))
    await press("Toggle left sidebar", "{Control>}o{/Control}")
    expect(field("Toggle left sidebar").value).toBe("Ctrl+O")
    await user.click(button("Reset shortcut: Quick open"))
    expect(screen.getByRole("alert").textContent).toBe(
      "Ctrl+O is already assigned to Toggle left sidebar.",
    )
    expect(field("Quick open").value).toBe("")
  })

  it("takes Delete only for the file tree, and says what it takes", async () => {
    const { press } = await setup()
    await press("Back", "{Delete}")
    expect(screen.getByRole("alert").textContent).toContain("function key")
    expect(field("Back").value).toBe("")
    await press("Rename in the file tree", "{Shift>}{Delete}{/Shift}")
    expect(field("Rename in the file tree").value).toBe("Shift+Delete")
  })

  it("keeps the other choices of an earlier version", async () => {
    const { user, saved } = await setup({
      sidebarShortcuts: {
        "toggle-sidebar": "Mod+J",
        "toggle-hidden-files": "Mod+Shift+H",
      },
    })
    expect(field("Toggle left sidebar").value).toBe("Ctrl+J")
    await user.click(button("Remove shortcut: Toggle left sidebar"))
    await waitFor(() =>
      expect(saved()).toMatchObject({
        shortcuts: { "toggle-sidebar": null },
        sidebarShortcuts: { "toggle-hidden-files": "Mod+Shift+H" },
      }),
    )
  })
})
