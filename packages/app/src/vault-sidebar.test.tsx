import type {
  Client,
  LinkRewrite,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

const trashed: Trash = {
  system: false,
  entries: [
    {
      path: ".rocky/trash/Old note.typ",
      original: "Old note.typ",
      kind: "note",
    },
  ],
}

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image"],
}

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

async function unused(): Promise<never> {
  throw new Error("not used by this test")
}

/** A client over one in-memory vault, with trash and settings to show. */
function fakeClient(): Client {
  const open: Record<string, string> = { "Ideas.typ": "= Ideas\n" }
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
    async writeNote() {},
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
      return trashed
    },
    async restore(path) {
      return (
        trashed.entries.find((entry) => entry.path === path)?.original ?? path
      )
    },
    // This test never creates, renames, or reads properties or links.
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

/** Opens the vault the picker offers, so the sidebar shows its tree. */
async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
  // The folders start closed; a click on a disabled button does nothing.
  await user.click(screen.getByRole("button", { name: "Expand all" }))
}

async function runCommand(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.keyboard("{Control>}p{/Control}")
  const palette = await screen.findByRole("dialog", { name: "Command palette" })
  await user.click(within(palette).getByRole("button", { name }))
}

/** The tree row of the entry at `path`. */
function row(path: string): HTMLElement {
  const found = document.querySelector(`[data-path="${path}"]`)
  if (!found) throw new Error(`no tree row at ${path}`)
  return found as HTMLElement
}

/** A stand-in for the browser's drag data, carrying one path. */
function dataTransferWith(path: string) {
  const values = new Map<string, string>([["text/rocky-path", path]])
  return {
    getData: (type: string) => values.get(type) ?? "",
    setData: (type: string, value: string) => void values.set(type, value),
    types: ["text/rocky-path"],
    effectAllowed: "move",
    dropEffect: "move",
  }
}

/** A folder node of the fake vault, with its folder note (ADR-0022). */
function folderNode(name: string, children: TreeNode[]): TreeNode {
  return {
    name,
    path: name,
    kind: "folder",
    folderNote: `${name}/${name}.typ`,
    children,
  }
}

/**
 * A client over a small in-memory vault with folders, recording every move
 * it is asked for: `Work/Ideas.typ` under `Work`, and two folders with
 * folder notes (`Archive`, `Projects`).
 */
function moveFakeClient(
  moves: { path: string; folder: string }[],
  moveTo?: (path: string, folder: string) => Promise<string>,
): Client {
  return {
    async openVault() {},
    async tree() {
      return {
        name: "",
        path: "",
        kind: "folder",
        children: [
          folderNode("Work", [
            {
              name: "Ideas.typ",
              path: "Work/Ideas.typ",
              kind: "note",
              children: [],
            },
          ]),
          folderNode("Archive", []),
          folderNode("Projects", [
            {
              name: "Rocky.typ",
              path: "Projects/Rocky.typ",
              kind: "note",
              children: [],
            },
          ]),
        ],
      }
    },
    async readNote() {
      return ""
    },
    async writeNote() {},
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
      return trashed
    },
    async restore(path) {
      return path
    },
    async moveTo(path, folder) {
      moves.push({ path, folder })
      if (moveTo) return moveTo(path, folder)
      const name = path.slice(path.lastIndexOf("/") + 1)
      return folder ? `${folder}/${name}` : name
    },
    // These tests move without links: no rewrites to preview.
    async moveRewrites() {
      return []
    },
    createNote: unused,
    createFile: unused,
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
    writeFileBytes: unused,
    createFolder: unused,
    rename: unused,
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
    applyLinkRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    dispose() {},
  }
}

describe("extra file-tree instances", () => {
  it("joins the open vault and keeps an independent folder root per instance", async () => {
    const user = userEvent.setup()
    render(<App client={moveFakeClient([])} pickVault={picks()} />)
    await openVault(user)

    await runCommand(user, "New file tree")
    await runCommand(user, "New file tree")
    const panel = screen.getByRole("region", { name: "Panel 1" })
    const tabs = within(panel).getAllByRole("tab", {
      name: "Files",
    })
    expect(tabs).toHaveLength(2)

    await user.click(tabs[0])
    let tree = within(panel).getByRole("navigation", { name: "Vault" })
    await user.click(
      await within(tree).findByRole("button", {
        name: "Root file tree at Work",
      }),
    )
    expect(within(tree).getByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(within(tree).queryByRole("button", { name: "Rocky" })).toBeNull()

    await user.click(tabs[1])
    tree = within(panel).getByRole("navigation", { name: "Vault" })
    await user.click(
      within(tree).getByRole("button", {
        name: "Root file tree at Projects",
      }),
    )
    expect(within(tree).getByRole("button", { name: "Rocky" })).toBeTruthy()
    expect(within(tree).queryByRole("button", { name: "Ideas" })).toBeNull()

    await user.click(tabs[0])
    tree = within(panel).getByRole("navigation", { name: "Vault" })
    expect(within(tree).getByText("File tree root: Work")).toBeTruthy()
    expect(within(tree).getByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(within(tree).queryByRole("button", { name: "Rocky" })).toBeNull()

    await user.click(
      within(tree).getByRole("button", { name: "Up one folder" }),
    )
    expect(within(tree).getByRole("button", { name: "Work" })).toBeTruthy()
    expect(within(tree).getByRole("button", { name: "Projects" })).toBeTruthy()

    await user.click(tabs[1])
    tree = within(panel).getByRole("navigation", { name: "Vault" })
    expect(within(tree).getByText("File tree root: Projects")).toBeTruthy()
    expect(within(tree).getByRole("button", { name: "Rocky" })).toBeTruthy()
  })
})

/** The rewrites renaming `Ideas.typ` to `Thoughts` would make: the link in
 * `Home.typ` changes its target. */
const rewrites: LinkRewrite[] = [
  {
    note: "Home.typ",
    from: 7,
    to: 12,
    oldTarget: "Ideas",
    newTarget: "Thoughts",
  },
]

/** A client over an in-memory vault with one linked note: renaming records
 * the rename and, when asked, the applied rewrites (issue #67). */
function linkFakeClient(
  calls: { renamed: string[]; applied: LinkRewrite[][] },
  planned: LinkRewrite[],
): Client {
  const open: Record<string, string> = {
    "Home.typ": '#link("Ideas")[to ideas]\n',
    "Ideas.typ": "= Ideas\n",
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
    async writeNote() {},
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
      return trashed
    },
    async restore(path) {
      return path
    },
    async rename(path, name) {
      calls.renamed.push(path)
      const to = `${name}.typ`
      open[to] = open[path] ?? ""
      delete open[path]
      return to
    },
    async renameRewrites() {
      return planned
    },
    drawingConversion: unused,
    convertDrawing: unused,
    async applyLinkRewrites(list) {
      calls.applied.push(list)
    },
    createNote: unused,
    createFile: unused,
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
    writeFileBytes: unused,
    createFolder: unused,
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
    moveRewrites: unused,
    dispose() {},
  }
}

const folderOf = (path: string, children: TreeNode[]): TreeNode => ({
  name: path,
  path,
  kind: "folder",
  children,
})

/** A note in a folder, which `shownIn` ("" for the vault itself) shows too. */
function cloneFakeClient(
  calls: {
    removed: { path: string; parent: string }[]
    trashed: string[]
  },
  shownIn = "Plain",
): Client {
  const base = fakeClient()
  let removed = false
  let homeTrashed = false
  const home: TreeNode = {
    name: "Shared.typ",
    path: "Home/Shared.typ",
    kind: "note",
    children: [],
  }
  return {
    ...base,
    async tree() {
      const clones = removed
        ? []
        : [{ ...home, clone: true, cloneParent: shownIn }]
      const homes = [folderOf("Home", [home])]
      if (homeTrashed) return folderOf("", [])
      return shownIn === ""
        ? folderOf("", [...homes, ...clones])
        : folderOf("", [...homes, folderOf(shownIn, clones)])
    },
    async removeClone(path, parent) {
      calls.removed.push({ path, parent })
      removed = true
    },
    async trash(path) {
      calls.trashed.push(path)
      homeTrashed = true
    },
  }
}

describe("Clones in the tree", () => {
  it.each(["Plain", ""])(
    "marks a clone in “%s” and removes only that position, never the file",
    async (shownIn) => {
      const calls = {
        removed: [] as { path: string; parent: string }[],
        trashed: [] as string[],
      }
      const user = userEvent.setup()
      render(
        <App client={cloneFakeClient(calls, shownIn)} pickVault={picks()} />,
      )
      await openVault(user)

      const positions = document.querySelectorAll(
        '[data-path="Home/Shared.typ"]',
      )
      expect(positions).toHaveLength(2)
      const [home, clone] = positions
      expect(within(home as HTMLElement).queryByText("Clone")).toBeNull()
      expect(within(clone as HTMLElement).getByText("Clone")).toBeTruthy()
      expect(
        within(clone as HTMLElement).queryByRole("button", {
          name: "Delete Shared",
        }),
      ).toBeNull()

      await user.click(
        within(clone as HTMLElement).getByRole("button", {
          name: "Remove clone Shared",
        }),
      )

      await waitFor(() =>
        expect(calls.removed).toEqual([
          { path: "Home/Shared.typ", parent: shownIn },
        ]),
      )
      expect(calls.trashed).toEqual([])
      await waitFor(() =>
        expect(
          document.querySelectorAll('[data-path="Home/Shared.typ"]'),
        ).toHaveLength(1),
      )
    },
  )

  it("still deletes the file from its home position", async () => {
    const calls = {
      removed: [] as { path: string; parent: string }[],
      trashed: [] as string[],
    }
    const user = userEvent.setup()
    render(<App client={cloneFakeClient(calls)} pickVault={picks()} />)
    await openVault(user)

    const home = document.querySelector('[data-path="Home/Shared.typ"]')
    await user.click(
      within(home as HTMLElement).getByRole("button", {
        name: "Delete Shared",
      }),
    )

    await waitFor(() => expect(calls.trashed).toEqual(["Home/Shared.typ"]))
    expect(calls.removed).toEqual([])
    await waitFor(() =>
      expect(
        document.querySelectorAll('[data-path="Home/Shared.typ"]'),
      ).toHaveLength(0),
    )
  })
})

/** A vault with a note, a root file and a folder containing only a file. */
function nonNoteFileFakeClient(openFile?: Client["openFile"]): Client {
  const base = fakeClient()
  return {
    ...base,
    async tree() {
      return {
        name: "",
        path: "",
        kind: "folder",
        children: [
          {
            name: "Ideas.typ",
            path: "Ideas.typ",
            kind: "note",
            children: [],
          },
          {
            name: "report.pdf",
            path: "report.pdf",
            kind: "file",
            children: [],
          },
          {
            name: "Assets",
            path: "Assets",
            kind: "folder",
            children: [
              {
                name: "photo.png",
                path: "Assets/photo.png",
                kind: "file",
                children: [],
              },
            ],
          },
        ],
      }
    },
    ...(openFile ? { openFile } : {}),
  }
}

describe("Non-note files in the tree (issue #78)", () => {
  it("shows web images and opens them in a tab while Image is on, then closes the tab when it turns off", async () => {
    URL.createObjectURL = () => "blob:rocky-image"
    URL.revokeObjectURL = () => {}
    const base = nonNoteFileFakeClient()
    const client: Client = {
      ...base,
      readFile: async () => new Uint8Array([1, 2, 3]),
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    expect(screen.queryByRole("button", { name: "report.pdf" })).toBeNull()
    await user.click(screen.getByRole("button", { name: "photo.png" }))
    expect(await screen.findByRole("img", { name: "photo.png" })).toBeTruthy()
    expect(screen.getByRole("tab", { name: "photo.png" })).toBeTruthy()

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))
    await user.click(screen.getByRole("switch", { name: "Image" }))
    await user.keyboard("{Escape}")

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "photo.png" })).toBeNull(),
    )
    expect(screen.queryByRole("img", { name: "photo.png" })).toBeNull()
  })

  it("opens desktop images in the system app while Image is off", async () => {
    const opened: string[] = []
    const base = nonNoteFileFakeClient(async (path) => {
      opened.push(path)
    })
    const client: Client = {
      ...base,
      hasSettings: async () => true,
      readSettings: async () => ({ ...settings, enabledPlugins: [] }),
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "photo.png" }))

    expect(opened).toEqual(["Assets/photo.png"])
    expect(screen.queryByRole("tab", { name: "photo.png" })).toBeNull()
  })

  it("waits for vault settings before allowing an image to open", async () => {
    const opened: string[] = []
    let settingsReady!: (settings: WorkspaceSettings) => void
    const base = nonNoteFileFakeClient(async (path) => {
      opened.push(path)
    })
    const client: Client = {
      ...base,
      hasSettings: async () => true,
      readSettings: () =>
        new Promise((resolve) => {
          settingsReady = resolve
        }),
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull()

    settingsReady({ ...settings, enabledPlugins: [] })
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Assets" }))
    await user.click(screen.getByRole("button", { name: "photo.png" }))

    expect(opened).toEqual(["Assets/photo.png"])
    expect(screen.queryByRole("tab", { name: "photo.png" })).toBeNull()
  })

  it("opens a desktop file in its system app through the client", async () => {
    const opened: string[] = []
    const user = userEvent.setup()
    render(
      <App
        client={nonNoteFileFakeClient(async (path) => {
          opened.push(path)
        })}
        pickVault={picks()}
      />,
    )
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "report.pdf" }))

    expect(opened).toEqual(["report.pdf"])
  })
})

describe("Trash and settings open as dialogs", () => {
  it("opens the Trash as a dialog, and closing it returns to the vault", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Trash" }))
    const dialog = await screen.findByRole("dialog", { name: "Trash" })
    expect(dialog.textContent).toContain("Old note.typ")

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Trash" })).toBeTruthy()
  })

  it("lists built-in plugins with their trust and per-vault switch", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))
    const dialog = screen.getByRole("dialog", { name: "Workspace settings" })
    expect(dialog.textContent).toContain("Image")
    expect(dialog.textContent).toContain("declarative")
    expect(dialog.textContent).toContain("vault:read")
    const toggle = within(dialog).getByRole("switch", { name: "Image" })
    expect((toggle as HTMLInputElement).checked).toBe(true)

    await user.click(toggle)

    expect((toggle as HTMLInputElement).checked).toBe(false)
  })

  it("opens the workspace settings as a dialog, and closing it returns to the vault", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    const dialog = await screen.findByRole("dialog", {
      name: "Workspace settings",
    })
    expect(dialog.textContent).toContain("Notes with the same name")

    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Ideas" })).toBeTruthy()
    expect(
      screen.getByRole("button", { name: "Workspace settings" }),
    ).toBeTruthy()
  })
})

describe("Moving by dragging in the tree", () => {
  it("moves a note dropped onto a folder", async () => {
    const moves: { path: string; folder: string }[] = []
    const user = userEvent.setup()
    render(<App client={moveFakeClient(moves)} pickVault={picks()} />)
    await openVault(user)

    const dataTransfer = dataTransferWith("Work/Ideas.typ")
    fireEvent.dragStart(row("Work/Ideas.typ"), { dataTransfer })
    fireEvent.dragOver(row("Archive"), { dataTransfer })
    fireEvent.drop(row("Archive"), { dataTransfer })

    await waitFor(() =>
      expect(moves).toEqual([{ path: "Work/Ideas.typ", folder: "Archive" }]),
    )
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("moves a folder dropped onto another folder", async () => {
    const moves: { path: string; folder: string }[] = []
    const user = userEvent.setup()
    render(<App client={moveFakeClient(moves)} pickVault={picks()} />)
    await openVault(user)

    const dataTransfer = dataTransferWith("Projects")
    fireEvent.dragStart(row("Projects"), { dataTransfer })
    fireEvent.drop(row("Archive"), { dataTransfer })

    await waitFor(() =>
      expect(moves).toEqual([{ path: "Projects", folder: "Archive" }]),
    )
  })

  it("shows the problem when a move is refused", async () => {
    const user = userEvent.setup()
    render(
      <App
        client={moveFakeClient([], async () => {
          throw new Error("that folder is taken")
        })}
        pickVault={picks()}
      />,
    )
    await openVault(user)

    const dataTransfer = dataTransferWith("Work/Ideas.typ")
    fireEvent.dragStart(row("Work/Ideas.typ"), { dataTransfer })
    fireEvent.drop(row("Archive"), { dataTransfer })

    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(screen.getByRole("alert").textContent).toContain("taken")
  })
})

/** Renames `Ideas.typ` to `Thoughts` through the tree's name field. */
async function renameIdeas(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Rename Ideas" }))
  await user.type(
    screen.getByRole("textbox", { name: "New name for Ideas" }),
    "Thoughts{Enter}",
  )
}

describe("Renaming previews the link rewrites (issue #67)", () => {
  it("shows the dialog with the rewrite when the renamed note is linked", async () => {
    const calls = { renamed: [] as string[], applied: [] as LinkRewrite[][] }
    const user = userEvent.setup()
    render(<App client={linkFakeClient(calls, rewrites)} pickVault={picks()} />)
    await openVault(user)

    await renameIdeas(user)

    const dialog = await screen.findByRole("dialog", { name: "Update links?" })
    expect(dialog.textContent).toContain("Home: Ideas → Thoughts")
    // The rename waits for the choice: nothing has happened yet.
    expect(calls.renamed).toEqual([])
    expect(calls.applied).toEqual([])
  })

  it("says which links could not be updated, with the rename done", async () => {
    const calls = { renamed: [] as string[], applied: [] as LinkRewrite[][] }
    const user = userEvent.setup()
    const client = linkFakeClient(calls, rewrites)
    client.applyLinkRewrites = async () => {
      throw new Error("1 link still points at the old name, in Home.typ")
    }
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await renameIdeas(user)
    await screen.findByRole("dialog", { name: "Update links?" })

    await user.click(screen.getByRole("button", { name: "Update links" }))

    expect(
      await screen.findByText(
        /Links to Ideas could not all be updated:.* in Home\.typ/,
      ),
    ).toBeTruthy()
    expect(calls.renamed).toEqual(["Ideas.typ"])
  })

  it("renames and applies the rewrites on Update links", async () => {
    const calls = { renamed: [] as string[], applied: [] as LinkRewrite[][] }
    const user = userEvent.setup()
    render(<App client={linkFakeClient(calls, rewrites)} pickVault={picks()} />)
    await openVault(user)
    await renameIdeas(user)
    await screen.findByRole("dialog", { name: "Update links?" })

    await user.click(screen.getByRole("button", { name: "Update links" }))

    await waitFor(() => expect(calls.renamed).toEqual(["Ideas.typ"]))
    await waitFor(() => expect(calls.applied).toEqual([rewrites]))
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Update links?" }),
      ).toBeNull(),
    )
  })

  it("renames without applying on Don't update", async () => {
    const calls = { renamed: [] as string[], applied: [] as LinkRewrite[][] }
    const user = userEvent.setup()
    render(<App client={linkFakeClient(calls, rewrites)} pickVault={picks()} />)
    await openVault(user)
    await renameIdeas(user)
    await screen.findByRole("dialog", { name: "Update links?" })

    await user.click(screen.getByRole("button", { name: "Don't update" }))

    await waitFor(() => expect(calls.renamed).toEqual(["Ideas.typ"]))
    expect(calls.applied).toEqual([])
  })

  it("aborts the rename when the dialog is closed", async () => {
    const calls = { renamed: [] as string[], applied: [] as LinkRewrite[][] }
    const user = userEvent.setup()
    render(<App client={linkFakeClient(calls, rewrites)} pickVault={picks()} />)
    await openVault(user)
    await renameIdeas(user)
    await screen.findByRole("dialog", { name: "Update links?" })

    await user.keyboard("{Escape}")

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Update links?" }),
      ).toBeNull(),
    )
    expect(calls.renamed).toEqual([])
    expect(calls.applied).toEqual([])
  })

  it("opens a vault with folders it may not read, and tells which", async () => {
    const user = userEvent.setup()
    const client = linkFakeClient({ renamed: [], applied: [] }, [])
    client.unreadable = async () =>
      ["a", "b", "c", "d", "e"].map((name) => ({
        path: `${name}/pgdata`,
        reason: "Permission denied",
      }))
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    expect(
      await screen.findByText(
        /a\/pgdata \(Permission denied\); .*c\/pgdata \(Permission denied\); and 2 more/,
      ),
    ).toBeTruthy()
    expect(await screen.findByText("Ideas")).toBeTruthy()
  })

  it("tells which spreadsheets it could not look into, with the rename done", async () => {
    for (const links of [rewrites, []]) {
      const calls = { renamed: [] as string[], applied: [] as LinkRewrite[][] }
      const user = userEvent.setup()
      const client = linkFakeClient(calls, links)
      client.unreadLinks = async () => [
        { path: "Work/Pay.xlsx", reason: "is protected by a password" },
      ]
      render(<App client={client} pickVault={picks()} />)
      await openVault(user)
      await renameIdeas(user)
      if (links.length > 0)
        await user.click(
          await screen.findByRole("button", { name: "Update links" }),
        )

      expect(
        await screen.findByText(/Work\/Pay\.xlsx is protected by a password/),
      ).toBeTruthy()
      expect(calls.renamed).toEqual(["Ideas.typ"])
      expect(calls.applied).toEqual(links.length > 0 ? [links] : [])
      cleanup()
    }
  })

  it("renames straight away when no links break", async () => {
    const calls = { renamed: [] as string[], applied: [] as LinkRewrite[][] }
    const user = userEvent.setup()
    render(<App client={linkFakeClient(calls, [])} pickVault={picks()} />)
    await openVault(user)

    await renameIdeas(user)

    await waitFor(() => expect(calls.renamed).toEqual(["Ideas.typ"]))
    expect(calls.applied).toEqual([])
    expect(screen.queryByRole("dialog", { name: "Update links?" })).toBeNull()
  })
})
