// Added by Rocky (not from Typbase).
//
// The backlinks tool (issue #65): the sidebar tab listing the notes that
// link to the focused one, opening the note on click.

import type { Client, TreeNode, WorkspaceSettings } from "@rocky/client"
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
}

function picks(): () => Promise<{ kind: "folder"; path: string }> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

/** The notes linking to each note, as the vault's index sees them. */
const backlinkIndex: Record<string, string[]> = {
  "Ideas.typ": ["Plan.typ"],
}

/** A client over one in-memory vault; only the focused note's backlinks
 * matter, and `backlinkIndex` answers them. */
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
    async backlinks(path) {
      return backlinkIndex[path] ?? []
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
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    usedBy: unused,
    dependents: unused,
    readFile: unused,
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

describe("the backlinks tool", () => {
  it("is a tab in the sidebar's tool rail, beside Files", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    expect(
      within(rail())
        .getByRole("tab", { name: "Backlinks" })
        .getAttribute("aria-selected"),
    ).toBe("false")
    expect(within(rail()).getByRole("tab", { name: "Files" })).toBeTruthy()
  })

  it("lists the notes linking to the focused note, and opens one on click", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Ideas")

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    const listed = await screen.findByRole("button", { name: "Plan" })
    expect(listed.getAttribute("title")).toBe("Plan.typ")

    await user.click(listed)
    // The linked note opens as a tab, as following a link does.
    expect(await screen.findByRole("tab", { name: "Plan" })).toBeTruthy()
  })

  it("says so when no note links to the focused one", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Work")

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    expect(await screen.findByText("No notes link here.")).toBeTruthy()
  })

  it("asks for a note when none is open", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)

    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))

    expect(
      await screen.findByText("Open a note to see the notes that link to it."),
    ).toBeTruthy()
  })

  it("follows the focused note: another note's backlinks are not shown", async () => {
    const user = userEvent.setup()
    render(<App client={fakeClient()} pickVault={picks()} />)
    await openVault(user)
    await openNote(user, "Ideas")
    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))
    await screen.findByRole("button", { name: "Plan" })

    // Focusing another note shows its own (empty) backlinks. With the
    // Backlinks tool showing, the file tree is hidden, so switching back
    // to Files comes first — as it would in use.
    await user.click(within(rail()).getByRole("tab", { name: "Files" }))
    await openNote(user, "Work")
    await user.click(within(rail()).getByRole("tab", { name: "Backlinks" }))
    expect(await screen.findByText("No notes link here.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Plan" })).toBeNull()
  })
})
