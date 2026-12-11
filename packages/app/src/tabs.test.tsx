import type {
  Client,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
}

const trashed: Trash = { system: false, entries: [] }

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

/** A client over one in-memory vault with three notes to open as tabs. */
function fakeClient(): Client {
  const open: Record<string, string> = {
    "Ideas.typ": "= Ideas\n",
    "Plan.typ": "= Plan\n",
    "Work.typ": "= Work\n",
  }
  return {
    async openVault() {},
    async tree() {
      const children: TreeNode[] = Object.keys(open).map((path) => ({
        name: path,
        path,
        kind: "note",
        children: [],
      }))
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote(path) {
      return open[path] ?? ""
    },
    async writeNote(path, text) {
      open[path] = text
    },
    async recentVaults() {
      return []
    },
    async readSettings() {
      return settings
    },
    async writeSettings() {},
    async listSnippets() {
      return []
    },
    async trashed() {
      return trashed
    },
    async restore(path) {
      return path
    },
    async createNote(folder, name) {
      const path = folder ? `${folder}/${name}.typ` : `${name}.typ`
      open[path] = ""
      return path
    },
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    readProperties: unused,
    writeProperties: unused,
    trash: unused,
    removeClone: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    search: unused,
    backlinks: unused,
    usedBy: unused,
    dependents: unused,
    readFile: unused,
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    dispose() {},
  }
}

/** Opens the vault the picker offers, so the sidebar shows its tree. */
async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

/** The main zone's panels, each a labelled region. */
function panels(): HTMLElement[] {
  return screen
    .getAllByRole("region", { name: /Panel \d+/ })
    .filter((element) => element.tagName === "SECTION")
}

function tabNames(container: HTMLElement): string[] {
  return within(container)
    .getAllByRole("tab")
    .map((tab) => tab.textContent)
}

describe("tabs in the main zone", () => {
  it("starts with the sample tab in one panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Welcome to Rocky"])
  })

  it("opening a note from the tree opens a tab in the focused panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))

    expect(tabNames(panels()[0])).toEqual(["Ideas"])
    expect(within(panels()[0]).getByRole("tab", { name: "Ideas" })).toBeTruthy()
  })

  it("opening a note already open focuses its tab instead of adding one", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Split panel" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Ideas" }))

    expect(panels()).toHaveLength(2)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
    expect(tabNames(panels()[1])).toEqual(["Plan"])
    expect(
      within(panels()[0])
        .getByRole("tab", { name: "Ideas" })
        .getAttribute("aria-selected"),
    ).toBe("true")
  })

  it("a note opened after splitting opens in the new panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Split panel" }))
    await user.click(screen.getByRole("button", { name: "Ideas" }))

    expect(panels()).toHaveLength(2)
    expect(tabNames(panels()[0])).toEqual(["Welcome to Rocky"])
    expect(tabNames(panels()[1])).toEqual(["Ideas"])
  })

  it("clicking a panel focuses it", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Split panel" }))

    expect(panels()[1].hasAttribute("data-focused")).toBe(true)
    expect(panels()[0].hasAttribute("data-focused")).toBe(false)

    await user.click(panels()[0])

    expect(panels()[0].hasAttribute("data-focused")).toBe(true)
    expect(panels()[1].hasAttribute("data-focused")).toBe(false)
  })

  it("tabs close with their close button", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Close Ideas" }))

    expect(tabNames(panels()[0])).toEqual(["Plan"])
  })

  it("a panel whose last tab closes is removed", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Split panel" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Close Plan" }))

    expect(panels()).toHaveLength(1)
    expect(tabNames(panels()[0])).toEqual(["Ideas"])
  })

  it("tabs reorder within their panel with the move buttons", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(screen.getByRole("button", { name: "Plan" }))
    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(tabNames(panels()[0])).toEqual(["Ideas", "Plan", "Work"])

    await user.click(screen.getByRole("button", { name: "Move Ideas right" }))
    expect(tabNames(panels()[0])).toEqual(["Plan", "Ideas", "Work"])

    await user.click(screen.getByRole("button", { name: "Move Ideas right" }))
    expect(tabNames(panels()[0])).toEqual(["Plan", "Work", "Ideas"])

    await user.click(screen.getByRole("button", { name: "Move Ideas left" }))
    expect(tabNames(panels()[0])).toEqual(["Plan", "Ideas", "Work"])
  })

  it("an empty main zone shows shortcuts instead of a panel", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(
      screen.getByRole("button", { name: "Close Welcome to Rocky" }),
    )

    expect(within(screen.getByRole("main")).queryByRole("tab")).toBeNull()
    const main = within(screen.getByRole("main"))
    expect(main.getByRole("button", { name: "New note" })).toBeTruthy()
    expect(main.getByRole("button", { name: "Switch vault" })).toBeTruthy()
    const quickOpen = main.getByRole("button", { name: "Quick open" })
    expect((quickOpen as HTMLButtonElement).disabled).toBe(false)
  })

  it("the New note shortcut opens the sidebar's name field and opens the note", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(
      screen.getByRole("button", { name: "Close Welcome to Rocky" }),
    )

    await user.click(
      within(screen.getByRole("main")).getByRole("button", {
        name: "New note",
      }),
    )
    const field = await screen.findByRole("textbox", { name: "Note name" })
    await user.type(field, "Fresh{Enter}")

    expect(tabNames(panels()[0])).toEqual(["Fresh"])
  })

  it("the Switch vault shortcut returns to the vault picker", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(
      screen.getByRole("button", { name: "Close Welcome to Rocky" }),
    )

    await user.click(
      within(screen.getByRole("main")).getByRole("button", {
        name: "Switch vault",
      }),
    )

    expect(screen.getByRole("button", { name: "Open folder…" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Ideas" })).toBeNull()
  })
})
