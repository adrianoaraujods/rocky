import type { Client, TreeNode, WorkspaceSettings } from "@rocky/client"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, expect, it, vi } from "vitest"

import { offeredTree } from "./hidden-files.ts"
import { App } from "./index.ts"

afterEach(cleanup)

const node = (
  path: string,
  kind: TreeNode["kind"],
  children: TreeNode[] = [],
): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind,
  children,
})

const tree = node("", "folder", [
  node(".notes", "folder", [node(".notes/Plan.typ", "note")]),
  node("Work", "folder", [
    node("Work/.Draft.typ", "note"),
    node("Work/v1.2.typ", "note"),
  ]),
  node("Ideas.typ", "note"),
])

const SETTINGS: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: [],
}

const pathsOf = (from: TreeNode): string[] =>
  from.children.flatMap((child) => [child.path, ...pathsOf(child)])

it("offers hidden files only when the settings include them in search", async () => {
  const offered = async (settings: Partial<WorkspaceSettings>) =>
    pathsOf(
      await offeredTree({
        tree: async () => tree,
        readSettings: async () => ({ ...SETTINGS, ...settings }),
      }),
    )
  const plain = ["Work", "Work/v1.2.typ", "Ideas.typ"]
  expect(await offered({})).toEqual(plain)
  expect(await offered({ showHiddenFiles: true })).toEqual(plain)
  expect(await offered({ includeHiddenInSearch: true })).toEqual(pathsOf(tree))
})

/** Opens the vault with a client whose settings are written by `write`. */
async function openVault(write: Client["writeSettings"]) {
  const answers: Partial<Client> = {
    tree: async () => tree,
    watchVault: () => () => {},
    watchConnection: () => () => {},
    recentVaults: async () => [],
    lastVault: undefined,
    hasSettings: async () => true,
    readLayout: async () => null,
    listSnippets: async () => [],
    listPlugins: async () => [],
    unreadable: async () => [],
    readSettings: async () => ({ ...SETTINGS, unknown: "kept" }),
    writeSettings: write,
  }
  const client = new Proxy(answers, {
    get: (known, method) =>
      method in known ? known[method as keyof Client] : async () => undefined,
  }) as Client
  const user = userEvent.setup()
  render(
    <App
      initialTheme="light"
      client={client}
      pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
    />,
  )
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  await screen.findByRole("treeitem", { name: "Ideas" })
  return user
}

const hiddenRow = () => screen.queryByRole("treeitem", { name: ".notes" })

it("Ctrl+H shows and hides them, and keeps the rest of the settings", async () => {
  const write = vi.fn<Client["writeSettings"]>(async () => {})
  const user = await openVault(write)
  expect(hiddenRow()).toBeNull()

  await user.keyboard("{Control>}h{/Control}")
  expect(hiddenRow()).toBeTruthy()
  await waitFor(() =>
    expect(write.mock.calls).toEqual([
      [{ ...SETTINGS, unknown: "kept", showHiddenFiles: true }],
    ]),
  )
  await user.keyboard("{Control>}h{/Control}")
  expect(hiddenRow()).toBeNull()
})

it("a choice that cannot be saved is taken back, and told until one is", async () => {
  const write = vi.fn<Client["writeSettings"]>()
  write.mockRejectedValueOnce(new Error("disk full"))
  write.mockResolvedValue(undefined)
  const user = await openVault(write)

  const button = screen.getByRole("button", { name: "Show hidden files" })
  await user.click(button)
  expect(await screen.findByText(/could not be saved.*disk full/)).toBeTruthy()
  expect(hiddenRow()).toBeNull()

  await user.click(button)
  expect(hiddenRow()).toBeTruthy()
  await waitFor(() => expect(screen.queryByText(/disk full/)).toBeNull())
})
