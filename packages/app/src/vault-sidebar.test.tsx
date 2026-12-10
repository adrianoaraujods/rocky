import type {
  Client,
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
    async readSettings() {
      return settings
    },
    async writeSettings() {},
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
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    readProperties: unused,
    writeProperties: unused,
    trash: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    backlinks: unused,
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
    async readSettings() {
      return settings
    },
    async writeSettings() {},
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
    createNote: unused,
    createFolder: unused,
    rename: unused,
    createChildNote: unused,
    readProperties: unused,
    writeProperties: unused,
    trash: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    backlinks: unused,
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    dispose() {},
  }
}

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
