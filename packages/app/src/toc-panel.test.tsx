// Added by Rocky (not from Typbase).
//
// The Outline tool (issue #65): the sidebar tab listing the
// focused note's headings; picking one jumps to it.

import type {
  Client,
  Heading,
  TreeNode,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import { TocPanel } from "./toc-panel.tsx"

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

/** The headings each note has, as the vault's index sees them. */
const headingIndex: Record<string, Heading[]> = {
  "Ideas.typ": [
    { text: "Details", offset: 23, label: null },
    { text: "Sub", offset: 33, label: null },
  ],
}

/** A client over one in-memory vault; only the focused note's headings
 * matter, and `headingIndex` answers them. */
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
    async noteHeadings(path) {
      return headingIndex[path] ?? []
    },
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

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

/** Opens the vault so the sidebar shows its tree. */
async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

/** Opens the note `name` from the vault's file tree. */
async function openNote(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(screen.getByRole("button", { name }))
}

/** The tool rail's tabs. */
function rail(): HTMLElement {
  return screen.getByRole("tablist", { name: "Tools" })
}

describe("the Outline tool", () => {
  it("lists the focused note's headings, and jumps to one on click", async () => {
    const user = userEvent.setup()
    const onJump = vi.fn<(offset: number) => void>()
    render(
      <TocPanel
        client={fakeClient()}
        path="Ideas.typ"
        active={true}
        onJump={onJump}
      />,
    )

    const details = await screen.findByRole("button", { name: "Details" })
    expect(screen.getByRole("button", { name: "Sub" })).toBeTruthy()

    await user.click(details)
    expect(onJump).toHaveBeenCalledExactlyOnceWith(23)
  })

  it("reads only while it is the showing tool", async () => {
    const noteHeadings = vi.fn<Client["noteHeadings"]>(
      fakeClient().noteHeadings,
    )
    render(
      <TocPanel
        client={{ ...fakeClient(), noteHeadings }}
        path="Ideas.typ"
        active={false}
        onJump={() => {}}
      />,
    )

    expect(noteHeadings).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull()
  })

  it("says so when the note has no headings", async () => {
    render(
      <TocPanel
        client={fakeClient()}
        path="Plan.typ"
        active={true}
        onJump={() => {}}
      />,
    )

    expect(await screen.findByText("This note has no headings.")).toBeTruthy()
  })

  it("asks for a note when none is open", async () => {
    render(
      <TocPanel
        client={fakeClient()}
        path=""
        active={true}
        onJump={() => {}}
      />,
    )

    expect(
      screen.getByText("Open a note or a PDF to see its outline."),
    ).toBeTruthy()
  })

  it("is a tab in the sidebar's tool rail, listing the focused note's headings", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Ideas")

    await user.click(within(rail()).getByRole("tab", { name: "Outline" }))

    expect(await screen.findByRole("button", { name: "Details" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Sub" })).toBeTruthy()
  })

  it("follows the focused note: another note's headings are not shown", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Ideas")
    await user.click(within(rail()).getByRole("tab", { name: "Outline" }))
    await screen.findByRole("button", { name: "Details" })

    // Focusing another note shows its own headings. With the Outline
    // tool showing, the file tree is hidden, so switching back to Files
    // comes first — as it would in use.
    await user.click(within(rail()).getByRole("tab", { name: "Files" }))
    await openNote(user, "Plan")
    await user.click(within(rail()).getByRole("tab", { name: "Outline" }))
    expect(await screen.findByText("This note has no headings.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull()
  })
})

function picks(): () => Promise<{ kind: "folder"; path: string }> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}
