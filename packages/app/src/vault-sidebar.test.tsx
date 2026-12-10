import type {
  Client,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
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
    dispose() {},
  }
}

/** Opens the vault the picker offers, so the sidebar shows its tree. */
async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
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
