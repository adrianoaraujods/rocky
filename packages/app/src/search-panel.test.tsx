// Full-text search (issue #71): the sidebar tool finds note content with
// context, and picking a result opens the note in a tab.

import type {
  Client,
  SearchResult,
  TreeNode,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

const originalMatchMedia = window.matchMedia

afterEach(() => {
  cleanup()
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  })
})

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image"],
}

function picks(): () => Promise<{ kind: "folder"; path: string }> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

function fakeClient(): Client {
  const open: Record<string, string> = {
    "Ideas.typ": "Nothing relevant here\n",
    "Journal.typ": "A milestone reached\n",
    "Work/Plan.typ": "= Plan\nFirst milestone\nThe MILESTONE ships Friday\n",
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
    async search(query): Promise<SearchResult[]> {
      const needle = query.trim().toLowerCase()
      if (!needle) return []
      return Object.entries(open).flatMap(([path, text]) => {
        const matches = text
          .split("\n")
          .flatMap((context, index) =>
            context.toLowerCase().includes(needle)
              ? [{ line: index + 1, context }]
              : [],
          )
        return matches.length > 0 ? [{ path, matches }] : []
      })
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
      return { system: false, entries: [] }
    },
    async restore(path) {
      return path
    },
    async createNote(folder, name) {
      const path = folder ? `${folder}/${name}.typ` : `${name}.typ`
      open[path] = ""
      return path
    },
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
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
    backlinks: unused,
    usedBy: unused,
    dependents: unused,
    readFile: unused,
    writeFile: unused,
    dispose() {},
  }
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

function rail(): HTMLElement {
  return screen.getByRole("tablist", { name: "Tools" })
}

describe("the full-text search tool", () => {
  it("is a tab in the left sidebar", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    expect(
      within(rail())
        .getByRole("tab", { name: "Search" })
        .getAttribute("aria-selected"),
    ).toBe("false")
  })

  it("finds note content with matching lines and opens a result", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(within(rail()).getByRole("tab", { name: "Search" }))

    const tool = screen.getByRole("region", { name: "Search" })
    await user.type(within(tool).getByLabelText("Search notes"), "milestone")

    const result = await within(tool).findByRole("button", {
      name: /Plan.*First milestone.*The MILESTONE ships Friday/,
    })
    expect(within(result).getByText("Line 2")).toBeTruthy()
    expect(within(result).getByText("Line 3")).toBeTruthy()
    expect(
      within(tool).getByRole("button", { name: /A milestone reached/ }),
    ).toBeTruthy()
    expect(within(tool).queryByRole("button", { name: /Ideas/ })).toBeNull()

    await user.click(result)
    expect(
      (await screen.findByRole("tab", { name: "Plan" })).getAttribute(
        "aria-selected",
      ),
    ).toBe("true")
  })

  it("reports when no note content matches", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(within(rail()).getByRole("tab", { name: "Search" }))

    await user.type(screen.getByLabelText("Search notes"), "absent")

    expect(await screen.findByText("No notes match “absent”.")).toBeTruthy()
  })
})
