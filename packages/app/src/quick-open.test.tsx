import type {
  Client,
  NoteSummary,
  TreeNode,
  WorkspaceSettings,
} from "@rocky/client"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import {
  loadQuickOpenNotes,
  QuickOpenDialog,
  type QuickOpenList,
} from "./quick-open.tsx"

afterEach(cleanup)

const node = (
  path: string,
  kind: TreeNode["kind"],
  rest: Partial<TreeNode> = {},
): TreeNode => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind,
  children: [],
  ...rest,
})

const tree = node("", "folder", {
  children: [
    node("Work", "folder", {
      folderNote: "Work/Work.typ",
      children: [node("Work/photo.png", "file")],
    }),
    // A clone is the note again, not another one.
    node("Ideas.typ", "note", {
      children: [node("Zoo.md", "note", { clone: true })],
    }),
    node("Zoo.md", "note"),
  ],
})

const summaries: NoteSummary[] = [
  { path: "Ideas.typ", title: "Project Ideas", aliases: ["Brainstorm"] },
  { path: "Work/Work.typ", title: null, aliases: [] },
  { path: "Zoo.md", title: null, aliases: [] },
]

const SETTINGS: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: [],
}

const named = {
  titles: "loading" as const,
  notes: [
    { path: "Ideas.typ", name: "Ideas", title: null, aliases: [] },
    { path: "Work/Work.typ", name: "Work", title: null, aliases: [] },
    { path: "Zoo.md", name: "Zoo", title: null, aliases: [] },
  ],
}
const titled = {
  titles: "read" as const,
  notes: summaries.map((note, i) => ({ ...note, name: named.notes[i].name })),
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

/** A client that answers when the test says so. */
function slowClient(namesFirst = true) {
  const notes = deferred<NoteSummary[]>()
  const files = deferred<TreeNode>()
  const asked = vi.fn<Client["tree"]>(() => files.promise)
  const show = vi.fn<(list: QuickOpenList) => void>()
  const loaded = loadQuickOpenNotes(
    {
      listNotes: () => notes.promise,
      tree: asked,
      readSettings: async () => SETTINGS,
    },
    show,
    namesFirst,
  )
  return { notes, files, tree: asked, show, loaded }
}

describe("loadQuickOpenNotes", () => {
  it("gives the notes by name while their titles are being read", async () => {
    const { notes, files, show, loaded } = slowClient()
    files.resolve(tree)
    await vi.waitFor(() => expect(show.mock.calls).toEqual([[named]]))

    notes.resolve(summaries)
    await loaded
    expect(show.mock.calls).toEqual([[named], [titled]])
  })

  it("never puts names back once the titles are there", async () => {
    const { notes, files, show, loaded } = slowClient()
    notes.resolve(summaries)
    await loaded
    files.resolve(tree)
    await files.promise
    await Promise.resolve()
    expect(show.mock.calls).toEqual([[titled]])
  })

  it("leaves the tree alone when the notes have been read", async () => {
    const { notes, show, loaded, tree: asked } = slowClient(false)
    notes.resolve(summaries)
    await loaded
    expect(show.mock.calls).toEqual([[titled]])
    expect(asked).not.toHaveBeenCalled()
  })

  it("fails when the notes cannot be read, whatever the tree says", async () => {
    const { notes, files, show, loaded } = slowClient()
    files.reject(new Error("no tree"))
    notes.reject(new Error("offline"))
    await expect(loaded).rejects.toThrow("offline")
    expect(show).not.toHaveBeenCalled()
  })
})

function openDialog(list?: QuickOpenList) {
  const onPick = vi.fn<(path: string) => void>()
  const dialog = (shown?: QuickOpenList) => (
    <QuickOpenDialog list={shown} onOpenChange={() => {}} onPick={onPick} />
  )
  const { rerender } = render(dialog(list))
  return {
    user: userEvent.setup(),
    onPick,
    update: (shown: QuickOpenList) => rerender(dialog(shown)),
  }
}

describe("QuickOpenDialog", () => {
  const loading = /Loading titles and aliases/

  it("opens a note by name before titles are there, and by title after", async () => {
    const { user, onPick, update } = openDialog(named)
    expect(screen.getByText(loading)).toBeTruthy()
    const filter = screen.getByLabelText<HTMLInputElement>("Filter notes")
    await user.type(filter, "zoo{Enter}")
    expect(onPick).toHaveBeenLastCalledWith("Zoo.md", false)

    await user.clear(filter)
    await user.type(filter, "brainstorm")
    expect(screen.queryByText(/No notes match/)).toBeNull()
    update(titled)
    expect(filter.value).toBe("brainstorm")
    expect(screen.queryByText(loading)).toBeNull()
    await user.keyboard("{Enter}")
    expect(onPick).toHaveBeenLastCalledWith("Ideas.typ", false)
  })
})

/** Opens a vault whose notes are read when the test says so. */
async function openVault() {
  const listings: ReturnType<typeof deferred<NoteSummary[]>>[] = []
  const answers: Partial<Client> = {
    tree: async () => tree,
    listNotes: () => {
      const listing = deferred<NoteSummary[]>()
      listings.push(listing)
      return listing.promise
    },
    watchVault: () => () => {},
    watchConnection: () => () => {},
    recentVaults: async () => [],
    lastVault: undefined,
    hasSettings: async () => true,
    readLayout: async () => null,
    listSnippets: async () => [],
    listPlugins: async () => [],
    unreadable: async () => [],
    readSettings: async () => SETTINGS,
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
  await screen.findByRole("treeitem", { name: "Zoo" })
  await user.keyboard("{Control>}o{/Control}")
  await screen.findByRole("button", { name: /Zoo\.md/ })
  return { user, listings }
}

describe("Ctrl+O", () => {
  it("still lists the notes by name when they cannot be read", async () => {
    const { user, listings } = await openVault()
    expect(screen.getByText("Loading titles and aliases…")).toBeTruthy()
    listings[0].reject(new Error("offline"))
    await screen.findByText(/could not be read: Error: offline/)
    expect(screen.getByRole("button", { name: /Zoo\.md/ })).toBeTruthy()
    expect(screen.queryByText("Loading titles and aliases…")).toBeNull()
    await user.keyboard("brainstorm")
    expect(
      screen.getByText(/Titles and aliases could not be read/),
    ).toBeTruthy()
  })

  it("does not come back when the notes are read after it was closed", async () => {
    const { user, listings } = await openVault()
    await user.keyboard("{Escape}")
    listings[0].resolve(summaries)
    await listings[0].promise
    await new Promise((resolve) => setTimeout(resolve))
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})
