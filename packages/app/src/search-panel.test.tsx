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
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import type { PdfDocument, PdfLoader } from "./pdf-document.ts"
import { splitPanel } from "./test-tools.ts"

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
  enabledPlugins: ["image", "pdf"],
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
      children.push({
        name: "Paper.pdf",
        path: "Papers/Paper.pdf",
        kind: "file",
        children: [],
      })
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
      // A PDF whose text the vault index holds (issue #94).
      if (needle === "quantum") {
        return [
          {
            path: "Papers/Paper.pdf",
            matches: [{ page: 3, line: 2, context: "a quantum leap" }],
          },
        ]
      }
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
    async hasSettings() {
      return true
    },
    async readSettings() {
      return settings
    },
    async writeSettings() {},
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
    drawingConversion: unused,
    convertDrawing: unused,
    createFile: unused,
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
    writeFileBytes: unused,
    pendingText: async () => [],
    contentHash: async () => "hash",
    setText: async () => undefined,
    clearText: async () => undefined,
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
    backlinks: unused,
    sheetBacklinks: async () => [],
    unreadLinks: async () => [],
    unreadable: async () => [],
    usedBy: unused,
    dependents: unused,
    async readFile() {
      return new Uint8Array([37, 80, 68, 70])
    },
    writeFile: unused,
    listPlugins: async () => [],
    readPluginFile: unused,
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

async function runCommand(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.keyboard("{Control>}p{/Control}")
  const palette = await screen.findByRole("dialog", { name: "Command palette" })
  await user.click(within(palette).getByRole("button", { name }))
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

  it("finds the text of a PDF by page and opens the PDF at that page", async () => {
    const load = vi.fn<PdfLoader>(async () => {
      const document: PdfDocument = {
        pageCount: 5,
        async getPage() {
          return {
            size: { width: 600, height: 800 },
            getText: async () => "",
            render: () => ({ done: Promise.resolve(), cancel() {} }),
            renderText: () => ({ done: Promise.resolve(), cancel() {} }),
            release() {},
          }
        },
        getOutline: async () => [],
        destroy: async () => {},
      }
      return document
    })
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} pdfLoader={load} />)
    await openVault(user)
    await user.click(within(rail()).getByRole("tab", { name: "Search" }))

    const tool = screen.getByRole("region", { name: "Search" })
    await user.type(within(tool).getByLabelText("Search notes"), "quantum")

    const result = await within(tool).findByRole("button", {
      name: /Paper\.pdf.*Page 3.*a quantum leap/,
    })
    await user.click(result)

    expect(
      (await screen.findByRole("tab", { name: "Paper.pdf" })).getAttribute(
        "aria-selected",
      ),
    ).toBe("true")
    expect(await screen.findByText("of 5")).toBeTruthy()
    expect(
      (screen.getByRole("spinbutton", { name: "Page" }) as HTMLInputElement)
        .value,
    ).toBe("3")
  })

  it("reports when no note content matches", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await user.click(within(rail()).getByRole("tab", { name: "Search" }))

    await user.type(screen.getByLabelText("Search notes"), "absent")

    expect(await screen.findByText("No notes match “absent”.")).toBeTruthy()
  })

  it("opens extra instances whose queries and close buttons are independent", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await splitPanel(user)

    await runCommand(user, "New search")
    await runCommand(user, "New search")
    const panel = screen.getByRole("region", { name: "Panel 2" })
    const tabs = within(panel).getAllByRole("tab", {
      name: "Search",
    })
    expect(tabs).toHaveLength(2)

    await user.click(tabs[0])
    let search = within(panel).getByRole("region", { name: "Search" })
    await user.type(within(search).getByLabelText("Search notes"), "milestone")
    expect(
      await within(search).findByRole("button", {
        name: /A milestone reached/,
      }),
    ).toBeTruthy()

    await user.click(tabs[1])
    search = within(panel).getByRole("region", { name: "Search" })
    await user.type(within(search).getByLabelText("Search notes"), "absent")
    expect(
      await within(search).findByText("No notes match “absent”."),
    ).toBeTruthy()

    await user.click(tabs[0])
    search = within(panel).getByRole("region", { name: "Search" })
    expect(
      (within(search).getByLabelText("Search notes") as HTMLInputElement).value,
    ).toBe("milestone")
    await user.click(tabs[1])
    await user.click(
      within(tabs[1].parentElement!).getByRole("button", {
        name: "Close Search",
      }),
    )
    expect(within(panel).getAllByRole("tab", { name: "Search" })).toHaveLength(
      1,
    )
    expect(within(rail()).getByRole("tab", { name: "Search" })).toBeTruthy()
  })
})
