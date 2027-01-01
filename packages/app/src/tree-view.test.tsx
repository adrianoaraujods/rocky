import {
  type Client,
  ClientError,
  type FolderChanges,
  type TreeNode,
  type WorkspaceSettings,
} from "@rocky/client"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { FileMenuContext } from "./file-menu.tsx"
import { validatePluginManifest } from "./plugins.ts"
import { localTime } from "./templates.ts"
import {
  type FileToFill,
  type TemplateScripts,
  ScriptCancelled,
  TemplateScriptsContext,
} from "./template-scripts.tsx"
import { OPEN_AFTER_MS } from "./use-tree-drag.ts"
import {
  type SidebarActions,
  VaultSidebar,
  type VaultSidebarProps,
} from "./vault-sidebar.tsx"

afterEach(() => {
  cleanup()
  // Base UI has one frame at a time for all its parts: when a faked one never
  // comes, no menu opens in the tests after it.
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers()
  vi.useRealTimers()
})

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: [],
}

const parent = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")))

const join = (folder: string, name: string) =>
  folder ? `${folder}/${name}` : name

/** A vault in memory: folders end in `/`, and `clones` names a folder that shows a file too. */
function memoryVault(
  paths: string[],
  {
    clones = {},
    broken = false,
  }: { clones?: Record<string, string>; broken?: boolean } = {},
) {
  const calls: string[] = []
  const vault = {
    paths,
    broken,
    calls,
    /** The template of new notes, by the place they are made in. */
    templates: {} as Record<string, string>,
  }
  function nodesIn(folder: string): TreeNode[] {
    const own = vault.paths
      .map((path) => path.replace(/\/$/, ""))
      .filter((path) => parent(path) === folder)
      .map((path): TreeNode => {
        const isFolder = vault.paths.includes(`${path}/`)
        const name = path.slice(path.lastIndexOf("/") + 1)
        const note = `${path}/${name}.typ`
        return {
          name,
          path,
          kind: isFolder ? "folder" : path.endsWith(".typ") ? "note" : "file",
          folderNote: isFolder && vault.paths.includes(note) ? note : undefined,
          children: isFolder
            ? nodesIn(path).filter((n) => n.path !== note)
            : [],
        }
      })
    const extra = Object.entries(clones)
      .filter(([path, at]) => at === folder && vault.paths.includes(path))
      .map(
        ([path, at]): TreeNode => ({
          name: path.slice(path.lastIndexOf("/") + 1),
          path,
          kind: "note",
          clone: true,
          cloneParent: at,
          children: [],
        }),
      )
    return [...own, ...extra]
  }
  function replace(from: string, to: string) {
    vault.paths = vault.paths.map((path) =>
      path === from || path.startsWith(`${from}/`)
        ? to + path.slice(from.length)
        : path,
    )
    return to
  }
  const client = {
    async tree() {
      if (vault.broken) throw new Error("no disk")
      return { name: "", path: "", kind: "folder", children: nodesIn("") }
    },
    readSettings: async () => settings,
    hasSettings: async () => true,
    readNote: async () => "",
    renameRewrites: async () => [],
    moveRewrites: async () => [],
    async createNote(folder: string, name: string, type?: string) {
      if (name.includes("#")) throw new Error(`"#" is not allowed`)
      const path = join(
        folder,
        `${name}${type === "drawing" ? ".excalidraw" : ".typ"}`,
      )
      vault.paths = [...vault.paths, path]
      return path
    },
    async createFile(folder: string, name: string) {
      const path = join(folder, name)
      if (vault.paths.includes(path)) {
        throw new ClientError("AlreadyExists", `${path} already exists`)
      }
      calls.push(`file ${path}`)
      vault.paths = [...vault.paths, path]
      return path
    },
    async copyFile(path: string) {
      calls.push(`copy ${path}`)
      const copy = path.replace(/(?<=[^/])(\.[^./]*)?$/, " 1$1")
      vault.paths = [...vault.paths, copy]
      return copy
    },
    async checkFromTemplate(template: string, place: string, name: string) {
      const path = join(place, name + /\.[^.]*$/.exec(template)?.[0])
      if (vault.paths.includes(path))
        throw new ClientError("AlreadyExists", `${path} already exists`)
    },
    async createFromTemplate(
      template: string,
      folder: string,
      name: string,
      now: string,
      values?: string,
    ) {
      if (name === "Broken")
        throw new ClientError("InvalidTemplate", `line 3: "x" is not known`)
      const path = join(folder, name + /\.[^.]*$/.exec(template)?.[0])
      if (vault.paths.includes(path))
        throw new ClientError("AlreadyExists", `${path} already exists`)
      calls.push(
        `${template} makes ${path} on ${now}${values ? ` with ${values}` : ""}`,
      )
      vault.paths = [...vault.paths, path]
      return { path }
    },
    newNoteTemplate: async (place: string) => vault.templates[place] ?? null,
    async changeFolderSettings(folder: string, changes: FolderChanges) {
      calls.push(`set ${folder || "/"} ${JSON.stringify(changes)}`)
      if (vault.broken) throw new Error("no disk")
    },
    async createFolder(folder: string, name: string) {
      vault.paths = [...vault.paths, `${join(folder, name)}/`]
      return join(folder, name)
    },
    async rename(path: string, name: string) {
      calls.push(`rename ${path} to ${name}`)
      if (name.includes("#")) throw new Error(`"#" is not allowed`)
      const suffix = path.endsWith(".typ") ? ".typ" : ""
      return replace(path, join(parent(path), name + suffix))
    },
    async moveTo(path: string, folder: string) {
      calls.push(`move ${path} to ${folder || "/"}`)
      return replace(path, join(folder, path.slice(path.lastIndexOf("/") + 1)))
    },
    async trash(path: string) {
      calls.push(`trash ${path}`)
      vault.paths = vault.paths.filter(
        (each) => each !== path && !each.startsWith(`${path}/`),
      )
    },
    async removeClone(path: string, from: string) {
      calls.push(`unlink ${path} from ${from}`)
      delete clones[path]
    },
  }
  return { client: client as unknown as Client, calls, vault }
}

const files = [
  "Archive/",
  "Work/",
  "Work/Clients/",
  "Work/Clients/Acme.typ",
  "Work/Ideas.typ",
  "Plain.typ",
]

/** Shows a vault's tree, with every folder open unless `asItStarts`. */
async function show(
  setup: ReturnType<typeof memoryVault>,
  props: Partial<VaultSidebarProps> = {},
  {
    asItStarts = false,
    valuesFor = async () => ({ now: localTime(new Date()) }),
  }: {
    asItStarts?: boolean
    valuesFor?: TemplateScripts["valuesFor"]
  } = {},
) {
  const opened: (string | undefined)[] = []
  const all: VaultSidebarProps = {
    client: setup.client,
    initialVault: { kind: "folder", path: "/home/me/Notes" },
    onOpenNote: (note) => void opened.push(note?.path),
    onRootChange: () => {},
    ...props,
  }
  const scripts = {
    valuesFor,
    readCommands: () => {},
    changeCommands: async () => {},
  }
  const view = render(<VaultSidebar {...all} />, {
    wrapper: ({ children }) => (
      <TemplateScriptsContext value={scripts}>
        {children}
      </TemplateScriptsContext>
    ),
  })
  await screen.findByRole("tree")
  // Does nothing while it is disabled, for a tree without folders.
  if (!asItStarts)
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }))
  return {
    opened,
    user: userEvent.setup(),
    update: (next: Partial<VaultSidebarProps>) =>
      view.rerender(<VaultSidebar {...all} {...next} />),
  }
}

const item = (name: string) => screen.getByRole("treeitem", { name })
const names = () =>
  screen
    .getAllByRole("treeitem")
    .map((element) => element.getAttribute("aria-label"))
const selected = () =>
  screen
    .getAllByRole("treeitem", { selected: true })
    .map((element) => element.getAttribute("aria-label"))
const focused = () => document.activeElement?.getAttribute("aria-label")

type User = ReturnType<typeof userEvent.setup>

async function newFile(user: User, type: string) {
  await user.click(screen.getByRole("button", { name: "New file" }))
  await user.click(await screen.findByRole("menuitem", { name: type }))
}

/** Picks `action` in the menu of the row `name`. */
async function chooseFrom(user: User, name: string, action: string | RegExp) {
  fireEvent.contextMenu(item(name))
  await user.click(await screen.findByRole("menuitem", { name: action }))
}

const hint = () => screen.queryByRole("status")?.textContent ?? ""

function dataTransfer() {
  const values = new Map<string, string>()
  return {
    getData: (type: string) => values.get(type) ?? "",
    setData: (type: string, value: string) => void values.set(type, value),
    get types() {
      return [...values.keys()]
    },
    effectAllowed: "all",
    dropEffect: "none",
  }
}

/** Picks up `name`, and says what hovering or dropping on another does. */
function drag(name: string) {
  const data = dataTransfer()
  const source = item(name)
  fireEvent.dragStart(source, { dataTransfer: data })
  return {
    over(target: Element) {
      fireEvent.dragOver(target, { dataTransfer: data })
      return {
        hint: hint(),
        effect: data.dropEffect,
      }
    },
    drop: (target: Element) => fireEvent.drop(target, { dataTransfer: data }),
    end: () => fireEvent.dragEnd(source, { dataTransfer: data }),
  }
}

describe("A tree of thousands of rows", () => {
  const many = Array.from(
    { length: 2000 },
    (_, index) => `Note ${String(index).padStart(4, "0")}.typ`,
  )

  it("draws the rows in sight and says how many there are", async () => {
    await show(memoryVault(many))

    expect(names().length).toBeLessThan(200)
    expect(item("Note 0000").getAttribute("aria-setsize")).toBe("2000")
  })

  it("goes to a row that is not drawn, and keeps it as others scroll", async () => {
    const { user } = await show(memoryVault(many))
    act(() => item("Note 0000").focus())

    await user.keyboard("{End}")
    expect(focused()).toBe("Note 1999")
    await user.keyboard("{ArrowUp}")
    expect(focused()).toBe("Note 1998")
    await user.keyboard("{Home}")
    expect(focused()).toBe("Note 0000")
    fireEvent.scroll(document)
    expect(focused()).toBe("Note 0000")
  })
})

/** A closed tree, and what asks it from a button that has the focus. */
async function outside(paths: string[], root = "") {
  const setup = memoryVault(paths)
  const actionsRef: { current: SidebarActions | undefined } = {
    current: undefined,
  }
  const shown = await show(
    setup,
    { actionsRef, root, onRootChange: (next) => update({ root: next }) },
    { asItStarts: true },
  )
  const update = (next: Partial<VaultSidebarProps>) =>
    shown.update({ actionsRef, ...next })
  const button = document.body.appendChild(document.createElement("button"))
  onTestFinished(() => button.remove())
  return {
    ...shown,
    update,
    setup,
    goTo(path: string) {
      button.focus()
      act(() => actionsRef.current?.showEntry(path))
    },
  }
}

describe("Going to an entry from outside the tree", () => {
  it("opens a folder with those around it, and focuses it", async () => {
    const { goTo } = await outside(files)

    goTo("Work/Clients")
    expect(names()).toEqual([
      "Archive",
      "Work",
      "Clients",
      "Acme",
      "Ideas",
      "Plain",
    ])
    expect(focused()).toBe("Clients")
    expect(screen.getByTitle("New folder in Clients")).toBeTruthy()

    // Again, after the focus went elsewhere.
    goTo("Work/Clients")
    expect(focused()).toBe("Clients")
  })

  it("focuses a file, and the folder of a folder note", async () => {
    const { goTo } = await outside([...files, "Work/Work.typ"])

    goTo("Work/Clients/Acme.typ")
    expect(focused()).toBe("Acme")
    goTo("Work/Work.typ")
    expect(focused()).toBe("Work")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("keeps the tree's root when the entry is in it, and else goes back to the vault's", async () => {
    const { goTo } = await outside(files, "Work")

    goTo("Work/Clients")
    expect(names()).toEqual(["Clients", "Acme", "Ideas"])
    expect(focused()).toBe("Clients")

    // The root itself has no row.
    goTo("Work")
    expect(names()).toContain("Archive")
    expect(focused()).toBe("Work")
  })

  it("goes to the closest shown folder of what is hidden", async () => {
    const { goTo, update } = await outside([
      ...files,
      "Work/.drafts/",
      "Work/.drafts/Plan.typ",
      ".private/",
      ".private/Diary.typ",
    ])

    goTo("Work/.drafts/Plan.typ")
    expect(focused()).toBe("Work")
    expect(item("Work").getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByTitle("New folder in Work")).toBeTruthy()

    // The folder the tree is rooted at has no row.
    update({ root: "Work" })
    expect(names()).not.toContain("Work")
    goTo("Work/.drafts")
    expect(focused()).toBe("Work")

    // None around it: the top of the vault.
    update({ root: "Work" })
    goTo(".private/Diary.typ")
    expect(focused()).toBe("Archive")
    expect(screen.queryByRole("alert")).toBeNull()

    goTo("Work/.gone")
    expect(screen.getByRole("alert").textContent).toBe(
      "Work/.gone is not in the file tree.",
    )

    update({ showHidden: true })
    goTo("Work/.drafts/Plan.typ")
    expect(focused()).toBe("Plan")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("says that an entry is no longer there", async () => {
    const { goTo } = await outside(files)

    goTo("Work/Gone")
    expect(screen.getByRole("alert").textContent).toBe(
      "Work/Gone is not in the file tree.",
    )
    goTo("Work")
    expect(screen.queryByRole("alert")).toBeNull()
  })
})

describe("The file tree's structure", () => {
  it("is a tree with levels, open states and one tab stop", async () => {
    await show(memoryVault(files))

    expect(names()).toEqual([
      "Archive",
      "Work",
      "Clients",
      "Acme",
      "Ideas",
      "Plain",
    ])
    expect(item("Acme").getAttribute("aria-level")).toBe("3")
    expect(item("Clients").getAttribute("aria-expanded")).toBe("true")
    expect(item("Acme").getAttribute("aria-expanded")).toBeNull()
    expect(item("Ideas").getAttribute("aria-posinset")).toBe("2")
    expect(item("Ideas").getAttribute("aria-setsize")).toBe("2")
    const stops = screen
      .getAllByRole("treeitem")
      .filter((element) => element.tabIndex === 0)
    expect(stops).toEqual([item("Archive")])
  })

  it("closes and opens a folder from its chevron or its name", async () => {
    const { user, opened } = await show(memoryVault(files))

    await user.click(screen.getByRole("button", { name: "Close folder Work" }))
    expect(names()).toEqual(["Archive", "Work", "Plain"])
    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(names()).toContain("Acme")
    expect(opened).toEqual([])
  })

  it("opens the folder note from the folder's name, which leaves the folder as it is", async () => {
    const { user, opened } = await show(
      memoryVault([...files, "Work/Work.typ"]),
    )

    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(opened).toEqual(["Work/Work.typ"])
    expect(names()).toContain("Ideas")

    await user.click(screen.getByRole("button", { name: "Close folder Work" }))
    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(opened).toEqual(["Work/Work.typ", "Work/Work.typ"])
    expect(names()).not.toContain("Ideas")
  })

  it("opens and closes a folder with a folder note from the rest of its row", async () => {
    const { user, opened } = await show(
      memoryVault([...files, "Work/Work.typ"]),
    )

    await user.click(item("Work"))
    expect(names()).not.toContain("Ideas")
    await user.click(item("Work").querySelector("[data-drag-image] > svg")!)
    expect(names()).toContain("Ideas")
    expect(opened).toEqual([])
    expect(focused()).toBe("Work")
  })

  it("opens a closed folder together with its folder note on Enter", async () => {
    const { user, opened } = await show(
      memoryVault([...files, "Work/Work.typ"]),
    )
    act(() => item("Work").focus())

    await user.keyboard("{ArrowLeft}")
    expect(names()).not.toContain("Ideas")
    await user.keyboard("{Enter}")

    expect(opened).toEqual(["Work/Work.typ"])
    expect(names()).toContain("Ideas")
  })

  it("marks the open note, and a folder whose note is open", async () => {
    const { update } = await show(memoryVault([...files, "Work/Work.typ"]), {
      activePath: "Work/Ideas.typ",
    })
    expect(selected()).toEqual(["Ideas"])
    expect(item("Ideas").tabIndex).toBe(0)

    update({ activePath: "Work/Work.typ" })
    expect(selected()).toEqual(["Work"])
  })

  it("roots the tree at a folder from its menu", async () => {
    const { user, update } = await show(memoryVault(files), {
      onRootChange: (root) => update({ root }),
    })

    await chooseFrom(user, "Work", "Root file tree here")

    expect(names()).toEqual(["Clients", "Acme", "Ideas"])
    // The row it was opened for is gone: the keyboard goes on in the tree.
    await waitFor(() => expect(focused()).toBe("Clients"))
  })

  it("gives the full path of a name that may be cut", async () => {
    await show(memoryVault(files))
    expect(screen.getByTitle("Work/Clients/Acme.typ").textContent).toBe("Acme")
  })
})

const toggle = (name: "Collapse all" | "Expand all") =>
  screen.getByRole<HTMLButtonElement>("button", { name })

describe("Collapse all and Expand all", () => {
  it("starts with every folder closed", async () => {
    await show(memoryVault(files), {}, { asItStarts: true })
    expect(names()).toEqual(["Archive", "Work", "Plain"])
    expect(item("Work").getAttribute("aria-expanded")).toBe("false")
  })

  it("opens every folder, nested ones too, then closes them all", async () => {
    const { user } = await show(memoryVault(files), {}, { asItStarts: true })

    await user.click(toggle("Expand all"))
    expect(names()).toContain("Acme")

    await user.click(toggle("Collapse all"))
    expect(names()).toEqual(["Archive", "Work", "Plain"])
    // The nested folder closed too, not only the one it is in.
    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(item("Clients").getAttribute("aria-expanded")).toBe("false")
  })

  it("collapses while any folder is open, and expands once none is", async () => {
    const { user } = await show(memoryVault(files), {}, { asItStarts: true })

    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(toggle("Collapse all")).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Work" }))
    expect(toggle("Expand all")).toBeTruthy()
  })

  it("is disabled in a tree without folders", async () => {
    await show(memoryVault(["Plain.typ"]))
    expect(toggle("Expand all").disabled).toBe(true)
  })
})

const newFolderTitle = () =>
  screen.getByRole("button", { name: "New folder" }).title

describe("Collapse all and Expand all inside one row", () => {
  const nested = [...files, "Home/", "Home/Rooms/", "Home/Rooms/Attic.typ"]

  it("opens all of a closed folder, and nothing outside it", async () => {
    const { user, opened } = await show(
      memoryVault(nested),
      {},
      { asItStarts: true },
    )

    await user.click(screen.getByRole("button", { name: "Expand all in Work" }))

    expect(names()).toEqual([
      "Archive",
      "Work",
      "Clients",
      "Acme",
      "Ideas",
      "Plain",
      "Home",
    ])
    expect(opened).toEqual([])
  })

  it("closes all of an open folder, and nothing outside it", async () => {
    const { user } = await show(memoryVault(nested))

    await user.click(
      screen.getByRole("button", { name: "Collapse all in Work" }),
    )
    expect(names()).toEqual([
      "Archive",
      "Work",
      "Plain",
      "Home",
      "Rooms",
      "Attic",
    ])

    // The nested folder closed too, not only the one it is in.
    await user.click(screen.getByRole("button", { name: "Open folder Work" }))
    expect(item("Clients").getAttribute("aria-expanded")).toBe("false")
  })

  it("is on the rows that hold something only", async () => {
    await show(memoryVault(files, { clones: { "Work/Ideas.typ": "Work" } }))

    expect(
      screen
        .getAllByRole("button", { name: /^(Collapse|Expand) all in / })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Collapse all in Work", "Collapse all in Clients"])
  })

  it("works from the keyboard, which stays on it", async () => {
    const { user } = await show(memoryVault(files), {}, { asItStarts: true })
    act(() => item("Work").focus())

    await user.tab()
    await user.tab()
    expect(focused()).toBe("Expand all in Work")
    await user.keyboard("{Enter}")
    expect(names()).toContain("Acme")
    expect(focused()).toBe("Collapse all in Work")
    await user.keyboard("{Enter}")
    expect(names()).toEqual(["Archive", "Work", "Plain"])
    expect(focused()).toBe("Expand all in Work")
  })

  it("goes to the row, from its button or its menu: new files go there", async () => {
    const { user } = await show(memoryVault(files))
    await user.click(screen.getByRole("button", { name: "Acme" }))
    expect(newFolderTitle()).toBe("New folder in Clients")
    await user.click(
      screen.getByRole("button", { name: "Collapse all in Work" }),
    )
    expect(newFolderTitle()).toBe("New folder in Work")

    await user.click(screen.getByRole("button", { name: "Expand all in Work" }))
    await user.click(screen.getByRole("button", { name: "Acme" }))
    fireEvent.contextMenu(item("Work"))
    await user.click(
      await screen.findByRole("menuitem", { name: "Collapse all" }),
    )
    expect(newFolderTitle()).toBe("New folder in Work")
  })

  it("is in the row's menu, when the row holds something", async () => {
    const { user } = await show(memoryVault(files), {}, { asItStarts: true })

    fireEvent.contextMenu(item("Work"))
    await user.click(
      await screen.findByRole("menuitem", { name: "Expand all" }),
    )
    expect(names()).toContain("Acme")
    await waitFor(() => expect(focused()).toBe("Work"))

    fireEvent.contextMenu(item("Work"))
    await user.click(
      await screen.findByRole("menuitem", { name: "Collapse all" }),
    )
    expect(names()).toEqual(["Archive", "Work", "Plain"])

    fireEvent.contextMenu(item("Archive"))
    await screen.findByRole("menu", { name: "Archive" })
    expect(screen.queryByRole("menuitem", { name: "Expand all" })).toBeNull()
  })
})

describe("The file tree's keyboard", () => {
  it("moves, opens and closes with the arrows, Home and End", async () => {
    const { user } = await show(memoryVault(files))
    await user.click(screen.getByRole("button", { name: "Plain" }))
    expect(focused()).toBe("Plain")

    await user.keyboard("{Home}{ArrowDown}")
    expect(focused()).toBe("Work")
    await user.keyboard("{ArrowLeft}")
    expect(item("Work").getAttribute("aria-expanded")).toBe("false")
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}")
    expect(focused()).toBe("Acme")
    await user.keyboard("{ArrowLeft}{ArrowUp}")
    expect(focused()).toBe("Work")
    await user.keyboard("{End}")
    expect(focused()).toBe("Plain")
  })

  it("opens with Enter, and finds a name as it is typed", async () => {
    const { user, opened } = await show(memoryVault(files))
    act(() => item("Archive").focus())

    await user.keyboard("id")
    expect(focused()).toBe("Ideas")
    await user.keyboard("{Enter}")

    await waitFor(() => expect(opened).toEqual(["Work/Ideas.typ"]))
    expect(focused()).toBe("Ideas")
  })

  it("reaches the row's actions with Tab, and goes back with Escape", async () => {
    const { user } = await show(memoryVault(files))
    act(() => item("Plain").focus())

    await user.tab()
    expect(focused()).toBe("More actions for Plain")
    await user.keyboard("{Escape}")
    expect(focused()).toBe("Plain")
  })

  it("deletes with Delete and goes on to the next row", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    act(() => item("Archive").focus())

    await user.keyboard("{Delete}")

    await waitFor(() => expect(names()).not.toContain("Archive"))
    expect(setup.calls).toEqual(["trash Archive"])
    expect(focused()).toBe("Work")
  })

  it("does not take the focus when a file goes while working elsewhere", async () => {
    const setup = memoryVault(files)
    let changed: (() => void) | undefined
    Object.assign(setup.client, {
      watchVault: (listener: () => void) => {
        changed = listener
        return () => {}
      },
    })
    const { user } = await show(setup)
    await user.click(screen.getByRole("button", { name: "Plain" }))
    const elsewhere = screen.getByRole("button", { name: "New folder" })
    act(() => elsewhere.focus())

    setup.vault.paths = files.filter((path) => path !== "Plain.typ")
    act(() => changed?.())

    await waitFor(() => expect(names()).not.toContain("Plain"))
    expect(document.activeElement).toBe(elsewhere)
  })
})

describe("Names typed in the tree", () => {
  it("renames with F2 and goes to the renamed entry", async () => {
    const { user } = await show(memoryVault(files))
    act(() => item("Ideas").focus())

    await user.keyboard("{F2}")
    const field = screen.getByRole("textbox", { name: "New name for Ideas" })
    expect(document.activeElement).toBe(field)
    await user.keyboard("Thoughts{Enter}")

    await waitFor(() => expect(focused()).toBe("Thoughts"))
    expect(names()).not.toContain("Ideas")
  })

  it("restores the name and the focus on Escape", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    act(() => item("Ideas").focus())

    await user.keyboard("{F2}Other{Escape}")

    expect(screen.queryByRole("textbox")).toBeNull()
    expect(focused()).toBe("Ideas")
    expect(setup.calls).toEqual([])
  })

  it("leaves an unchanged name alone", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    act(() => item("Ideas").focus())

    await user.keyboard("{F2}{Enter}")

    expect(focused()).toBe("Ideas")
    expect(setup.calls).toEqual([])
  })

  it("describes the field with its problem and keeps what was typed", async () => {
    const { user } = await show(memoryVault(files))
    await user.click(screen.getByRole("button", { name: "Rename Ideas" }))
    await user.keyboard("A#B{Enter}")

    const problem = await screen.findByRole("alert")
    const field = screen.getByRole<HTMLInputElement>("textbox")
    expect(problem.textContent).toContain("not allowed")
    expect(field.getAttribute("aria-describedby")).toBe(problem.id)
    expect(field.value).toBe("A#B")
    expect(document.activeElement).toBe(field)

    await user.type(field, "C")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("leaves the field open that was asked for as a rename was under way", async () => {
    const setup = memoryVault(files)
    const { tree } = setup.client
    const { user } = await show(setup)
    const waiting: (() => void)[] = []
    setup.client.tree = async () => {
      await new Promise<void>((resolve) => waiting.push(resolve))
      return tree.call(setup.client)
    }
    await user.click(screen.getByRole("button", { name: "Rename Ideas" }))
    await user.keyboard("Thoughts{Enter}")
    await waitFor(() => expect(setup.calls).not.toEqual([]))

    await user.click(screen.getByRole("button", { name: "Rename Work" }))
    await act(async () => waiting.forEach((answer) => answer()))

    await screen.findByRole("button", { name: "Rename Thoughts" })
    expect(
      screen.getByRole("textbox", { name: "New name for Work" }),
    ).toBeTruthy()
  })

  it("makes a folder in a closed one, which opens, and goes to it", async () => {
    const { user } = await show(memoryVault(files))
    await user.click(screen.getByRole("button", { name: "Close folder Work" }))

    await chooseFrom(user, "Work", "Folder")
    await user.keyboard("Drafts{Enter}")

    await waitFor(() => expect(focused()).toBe("Drafts"))
    expect(item("Drafts").getAttribute("aria-level")).toBe("2")
  })

  it("goes back to the button that opened the field on Escape", async () => {
    const { user } = await show(memoryVault(files))
    const button = screen.getByRole("button", { name: "New folder" })

    await user.click(button)
    await user.keyboard("Dra{Escape}")

    expect(document.activeElement).toBe(button)
    expect(names()).not.toContain("Dra")
  })

  it("renames a note that also has a clone, from one field", async () => {
    const { user } = await show(
      memoryVault(files, { clones: { "Work/Ideas.typ": "Archive" } }),
    )

    await user.click(screen.getAllByRole("button", { name: "Rename Ideas" })[0])
    expect(screen.getAllByRole("textbox")).toHaveLength(1)
    await user.keyboard("Thoughts{Enter}")

    await waitFor(() => expect(names()).toContain("Thoughts"))
  })

  it("keeps a closed folder closed when it is renamed", async () => {
    const { user } = await show(memoryVault(files))
    act(() => item("Work").focus())

    await user.keyboard("{ArrowLeft}{F2}Jobs{Enter}")

    await waitFor(() => expect(focused()).toBe("Jobs"))
    expect(item("Jobs").getAttribute("aria-expanded")).toBe("false")
  })

  it("makes new notes in the folder the tree is rooted at", async () => {
    const setup = memoryVault(files)
    const { user, opened } = await show(setup, { root: "Work" })

    await newFile(user, "Typst note")
    await user.keyboard("Plan{Enter}")

    await waitFor(() => expect(opened).toEqual(["Work/Plan.typ"]))
  })
})

const menuItems = async () =>
  (await screen.findAllByRole("menuitem")).map((each) => each.textContent)
const field = () => screen.getByRole<HTMLInputElement>("textbox")
const placed = () => screen.getByRole("button", { name: "New folder" }).title

describe("New file and New folder", () => {
  const drawings: Partial<VaultSidebarProps> = {
    settings: {
      ...settings,
      enabledPlugins: ["markdown", "excalidraw", "spreadsheet"],
    },
  }

  it("are the only buttons that make something", async () => {
    await show(memoryVault(files), drawings)
    const buttons = screen
      .getAllByRole("button", { name: /new|create/i })
      .map((button) => button.getAttribute("aria-label"))
    expect(buttons).toEqual(["New file", "New folder"])
  })

  it("New file follows the enabled plugins, a third party's too", async () => {
    const { user, update } = await show(memoryVault(files), drawings)
    await user.click(screen.getByRole("button", { name: "New file" }))
    expect(await menuItems()).toEqual([
      "Typst note",
      "Markdown note",
      "Drawing",
      "Spreadsheet",
    ])
    await user.keyboard("{Escape}")
    expect(focused()).toBe("New file")

    const nfo = {
      id: "nfo",
      name: "NFO",
      version: "1.0.0",
      apiVersion: 1,
      platforms: ["web"],
      tier: "declarative",
      permissions: [],
      contributes: {
        documentTypes: [
          {
            id: "nfo",
            name: "NFO file",
            extensions: [".nfo"],
            note: false,
            view: "code",
            create: { text: "hi" },
          },
          // Only shown, never made.
          {
            id: "diz",
            name: "DIZ file",
            extensions: [".diz"],
            note: false,
            view: "code",
          },
        ],
      },
    }
    update({
      plugins: [validatePluginManifest(nfo)],
      settings: { ...settings, enabledPlugins: ["nfo"] },
    })
    await user.click(screen.getByRole("button", { name: "New file" }))
    expect(await menuItems()).toEqual(["Typst note", "NFO file"])
  })

  it("make a file from the keyboard alone, and Escape goes back", async () => {
    const setup = memoryVault(files)
    const opened: string[] = []
    const { user } = await show(setup, {
      ...drawings,
      onOpenPluginFile: (file, plugin, type) =>
        void opened.push(`${file.path} ${plugin} ${type}`),
    })
    act(() => screen.getByRole("button", { name: "New file" }).focus())
    await user.keyboard("{Enter}")
    await screen.findByRole("menu", { name: "New file" })
    await user.keyboard("Dr{Enter}")
    expect(document.activeElement).toBe(field())
    await user.keyboard("Nope{Escape}")
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(focused()).toBe("New file")

    await user.keyboard("{Enter}")
    await screen.findByRole("menu")
    await user.keyboard("Dr{Enter}Sketch.excalidraw{Enter}")
    await waitFor(() =>
      expect(opened).toEqual(["Sketch.excalidraw excalidraw drawing"]),
    )
    // The core writes what a new note holds.
    expect(setup.calls).toEqual([])
  })

  it("go in the selected folder, opening every folder around it", async () => {
    const { user, update } = await show(
      memoryVault(files),
      { activePath: "Plain.typ" },
      { asItStarts: true },
    )
    expect(placed()).toBe("New folder at the top level")

    // The open file's folder, although it is closed.
    update({ activePath: "Work/Clients/Acme.typ" })
    expect(placed()).toBe("New folder in Clients")
    await user.click(screen.getByRole("button", { name: "New folder" }))
    await user.keyboard("Old{Enter}")
    await waitFor(() => expect(focused()).toBe("Old"))
    expect(item("Old").getAttribute("aria-level")).toBe("3")

    // What was made is selected, and so is what the user goes to next.
    expect(placed()).toBe("New folder in Old")
    await user.click(item("Archive"))
    expect(placed()).toBe("New folder in Archive")
    // Archive is open now: the first arrow closes it, the next leaves it.
    await user.keyboard("{ArrowLeft}")
    expect(placed()).toBe("New folder in Archive")
    await user.keyboard("{ArrowLeft}")
    expect(placed()).toBe("New folder at the top level")
    await user.click(item("Archive"))
    await user.click(screen.getByRole("tree").parentElement as Element)
    expect(placed()).toBe("New folder at the top level")
    // Opening another file goes to its folder.
    await user.click(item("Archive"))
    update({ activePath: "Work/Ideas.typ" })
    expect(placed()).toBe("New folder in Work")
  })

  it("leave a folder that is gone for the one around it", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    act(() => item("Clients").focus())
    await user.click(screen.getByRole("button", { name: "Clients" }))
    await user.keyboard("{Delete}")
    await waitFor(() => expect(names()).not.toContain("Clients"))
    expect(screen.getByRole("button", { name: "New folder" }).title).toBe(
      "New folder in Work",
    )
  })

  it("an empty name is a free one", async () => {
    const setup = memoryVault([
      "Untitled/",
      "Work/",
      "Work/untitled.typ",
      "Work/Untitled.xlsx",
    ])
    const { user, opened } = await show(setup, drawings)

    await newFile(user, "Typst note")
    // Notes share one name space, whatever folder they are in.
    expect(field().placeholder).toBe("Untitled 2")
    await user.keyboard("{Enter}")
    await waitFor(() => expect(opened).toEqual(["Untitled 2.typ"]))

    await user.click(screen.getByRole("button", { name: "New folder" }))
    expect(field().placeholder).toBe("Untitled 2")
    await user.keyboard("{Escape}")
    await newFile(user, "Spreadsheet")
    expect(field().placeholder).toBe("Untitled")
    await user.keyboard("{Escape}")
    await user.click(item("Work"))
    await newFile(user, "Spreadsheet")
    expect(field().placeholder).toBe("Untitled 2")
  })

  it("a blank name moves on when the tree did not show what is there", async () => {
    const setup = memoryVault([])
    const { user } = await show(setup, drawings)
    setup.vault.paths = ["Untitled.xlsx", "Untitled 2.xlsx"]
    await newFile(user, "Spreadsheet")
    // Only the extension is no name either.
    await user.keyboard(".xlsx{Enter}")
    await waitFor(() => expect(setup.calls).toEqual(["file Untitled 3.xlsx"]))
  })

  it("keeps another extension of the type", async () => {
    const setup = memoryVault([])
    const { user } = await show(setup, drawings)
    await newFile(user, "Spreadsheet")
    await user.keyboard("Data.csv{Enter}")
    await waitFor(() => expect(setup.calls).toEqual(["file Data.csv"]))
  })

  it("the selected folder stays selected as it is renamed", async () => {
    const shown: { update?: (next: Partial<VaultSidebarProps>) => void } = {}
    const view = await show(memoryVault(files), {
      activePath: "Work/Clients/Acme.typ",
      onMoved: () => shown.update?.({ activePath: "Jobs/Clients/Acme.typ" }),
    })
    shown.update = view.update
    await view.user.click(item("Work"))
    await view.user.keyboard("{F2}Jobs{Enter}")
    await waitFor(() => expect(focused()).toBe("Jobs"))
    expect(placed()).toBe("New folder in Jobs")
  })

  it("a name that is taken is refused at the field", async () => {
    const setup = memoryVault(["Sales.xlsx"])
    const { user } = await show(setup, drawings)
    await newFile(user, "Spreadsheet")
    await user.keyboard("Sales{Enter}")
    expect((await screen.findByRole("alert")).textContent).toContain(
      "already exists",
    )
    expect(field().value).toBe("Sales")
    expect(document.activeElement).toBe(field())
  })
})

/** Opens a row's menu in an app with `panelRoom`, which opens notes only. */
async function openItems(name: string, panelRoom?: boolean) {
  const opened: unknown[] = []
  const setup = memoryVault([...files, "Work/Work.typ", "Photo.png"])
  const user = userEvent.setup()
  render(
    <FileMenuContext
      value={{
        opensInTab: (path) => path.endsWith(".typ"),
        openInTab: (...asked) => void opened.push(asked),
        panelRoom,
        copyVaultPath: () => {},
        hasIcon: (path) => path.endsWith(".typ"),
        changeIcon: () => {},
      }}
    >
      <VaultSidebar
        client={{ ...setup.client, openFile: async () => {} }}
        initialVault={{ kind: "folder", path: "/home/me/Notes" }}
        onOpenNote={() => {}}
      />
    </FileMenuContext>,
  )
  await screen.findByRole("tree")
  fireEvent.contextMenu(item(name))
  const items = await menuItems()
  return {
    user,
    opened,
    items: items.filter((each) => each?.startsWith("Open")),
  }
}

const nameField = (name: string) =>
  screen.findByRole<HTMLInputElement>("textbox", {
    name: `New name for ${name}`,
  })

const opensOutside = async () => {}

describe("Make a copy", () => {
  it("copies the file, goes to the copy and lets its name be typed over", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    await chooseFrom(user, "Ideas", "Make a copy")

    const input = await nameField("Ideas 1")
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(setup.calls).toEqual(["copy Work/Ideas.typ"])
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 7])

    await user.keyboard("Thoughts{Enter}")
    await waitFor(() => expect(focused()).toBe("Thoughts"))
    expect(names()).toContain("Ideas")
  })

  it("keeps the copy's name and goes to it on Escape", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    await chooseFrom(user, "Ideas", "Make a copy")
    await nameField("Ideas 1")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(focused()).toBe("Ideas 1"))
    expect(setup.calls).toEqual(["copy Work/Ideas.typ"])
  })

  it("works for files Rocky cannot open, and for names with no extension", async () => {
    const setup = memoryVault(["disk.iso", ".env"])
    const { user } = await show(
      { ...setup, client: { ...setup.client, openFile: opensOutside } },
      { showHidden: true },
    )
    await chooseFrom(user, "disk.iso", "Make a copy")
    expect((await nameField("disk 1.iso")).value).toBe("disk 1")
    await user.keyboard("{Escape}")
    act(() => item(".env").focus())
    await user.keyboard("{F2}")
    expect((await nameField(".env")).value).toBe(".env")
  })

  it("shows a clone's copy next to its home, in a closed folder", async () => {
    const setup = memoryVault(files, {
      clones: { "Work/Ideas.typ": "Archive" },
    })
    const { user } = await show(setup, {}, { asItStarts: true })
    await user.click(
      screen.getByRole("button", { name: "Open folder Archive" }),
    )
    await chooseFrom(user, "Ideas, clone", "Make a copy")
    await nameField("Ideas 1")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(focused()).toBe("Ideas 1"))
    expect(item("Ideas 1").dataset.path).toBe("Work/Ideas 1.typ")
  })

  it("copies nothing when the file's edits cannot be saved, and says so", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup, {
      onBeforeCopy: async () => {
        throw new Error("no room on the disk")
      },
    })
    await chooseFrom(user, "Ideas", "Make a copy")
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Ideas could not be copied: no room on the disk",
    )
    expect(setup.calls).toEqual([])
    expect(screen.queryByRole("textbox")).toBeNull()
  })

  it("leaves alone who types elsewhere by the time a copy is made", async () => {
    const setup = memoryVault(files)
    let saved: (() => void) | undefined
    const saving = new Promise<void>((done) => {
      saved = done
    })
    const { user } = await show(setup, { onBeforeCopy: () => saving })
    const elsewhere = document.body.appendChild(document.createElement("input"))
    onTestFinished(() => elsewhere.remove())
    await chooseFrom(user, "Ideas", "Make a copy")
    await user.click(elsewhere)
    saved?.()
    await waitFor(() => expect(names()).toContain("Ideas 1"))
    expect(document.activeElement).toBe(elsewhere)
    expect(screen.getAllByRole("textbox")).toEqual([elsewhere])
  })

  it("is not in a folder's menu", async () => {
    await show(memoryVault(files))
    fireEvent.contextMenu(item("Work"))
    expect(await menuItems()).not.toContain("Make a copy")
  })
})

describe("A folder's settings", () => {
  it("has the note of the row be its folder note, but not at the top", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    await chooseFrom(user, "Ideas", "Use as folder note")
    await waitFor(() =>
      expect(setup.calls).toEqual([`set Work {"index":"Ideas.typ"}`]),
    )
    fireEvent.contextMenu(item("Plain"))
    const top = await screen.findByRole("menuitem", {
      name: "Use as folder note",
    })
    expect(top.getAttribute("aria-disabled")).toBe("true")
    expect(top.getAttribute("aria-description")).toBe(
      "The top level has no folder note",
    )
  })

  it("tells when they cannot be written", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    setup.vault.broken = true
    await chooseFrom(user, "Ideas", "Use as folder note")
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Ideas could not be made the folder note: no disk",
    )
  })

  it("have a new note start from the folder's template, saved first", async () => {
    const setup = memoryVault(files)
    setup.vault.templates = { Work: "Plain.typ" }
    const notes: unknown[] = []
    const { user } = await show(setup, {
      onBeforeCopy: async (path) => void setup.calls.push(`save ${path}`),
      onOpenNote: (note) => void notes.push(note),
    })
    await chooseFrom(user, "Work", "Typst note")
    await user.keyboard("Plan{Enter}")
    // Without a text: it has the template's, which is read.
    await waitFor(() =>
      expect(notes).toEqual([{ path: "Work/Plan.typ", name: "Plan" }]),
    )
    expect(setup.calls).toEqual([
      "save Plain.typ",
      expect.stringMatching(/^Plain.typ makes Work\/Plan.typ on \d{4}-/),
    ])
  })
})

describe("A row's menu", () => {
  it("makes things in its folder, from a right click", async () => {
    const { user, opened } = await show(memoryVault(files))
    fireEvent.contextMenu(item("Clients"), { clientX: 20, clientY: 30 })
    expect(await menuItems()).toEqual([
      "Typst note",
      "Folder",
      "Rename…F2",
      "Move folder to…",
      "Show also in…",
      "Change icon",
      "Folder settings…",
      "Reorder items…",
      "Collapse all",
      "Root file tree here",
      "Delete folderDelete",
    ])
    await user.click(screen.getByRole("menuitem", { name: "Typst note" }))
    expect(focused()).toBe("Typst note name")
    await user.keyboard("Zeta{Enter}")
    await waitFor(() => expect(opened).toEqual(["Work/Clients/Zeta.typ"]))
  })

  it("opens with Shift+F10, and Escape goes back to the row", async () => {
    const { user } = await show(memoryVault(files))
    act(() => item("Work").focus())
    await user.keyboard("{Shift>}{F10}{/Shift}")
    await screen.findByRole("menu", { name: "Work" })
    await user.keyboard("{Escape}")
    await waitFor(() => expect(focused()).toBe("Work"))

    await user.keyboard("{Shift>}{F10}{/Shift}")
    await screen.findByRole("menu", { name: "Work" })
    await user.keyboard("Fo{Enter}")
    expect(focused()).toBe("Folder name")
    await user.keyboard("{Escape}")
    expect(focused()).toBe("Work")
  })

  it("makes things at the top level from the space below the rows", async () => {
    const { user, opened } = await show(memoryVault(files))
    fireEvent.contextMenu(screen.getByRole("tree").parentElement as Element, {
      clientX: 20,
      clientY: 300,
    })
    await user.click(screen.getByRole("menuitem", { name: "Typst note" }))
    await user.keyboard("Top{Enter}")
    await waitFor(() => expect(opened).toEqual(["Top.typ"]))
  })

  it("stays the row's when the menu itself is right-clicked", async () => {
    await show(memoryVault(files))
    fireEvent.contextMenu(item("Work"))
    fireEvent.contextMenu(
      await screen.findByRole("menuitem", { name: "Typst note" }),
    )
    expect(screen.getByRole("menu", { name: "Work" })).toBeTruthy()
  })

  it("starts with the ways to open a file", async () => {
    const { user, opened, items } = await openItems("Plain", true)
    expect(items).toEqual(["Open in new tab", "Open to the right"])
    expect((await menuItems())[0]).toBe("Open in new tab")
    expect(screen.getByRole("menu").firstElementChild?.role).toBe("menuitem")
    await user.click(screen.getByRole("menuitem", { name: "Open in new tab" }))
    fireEvent.contextMenu(item("Plain"))
    await user.click(
      await screen.findByRole("menuitem", { name: "Open to the right" }),
    )
    expect(opened).toEqual([
      ["Plain.typ", true],
      ["Plain.typ", "beside"],
    ])
  })

  it("opens a folder's note, and offers nothing for a folder without one", async () => {
    const { user, opened } = await openItems("Work", true)
    await user.click(screen.getByRole("menuitem", { name: "Open in new tab" }))
    expect(opened).toEqual([["Work/Work.typ", true]])
    cleanup()
    expect((await openItems("Archive", true)).items).toEqual([])
  })

  it("leaves out what the app cannot do, and says why it cannot now", async () => {
    expect((await openItems("Photo.png", true)).items).toEqual([])
    cleanup()
    // One panel shows at a time.
    expect((await openItems("Plain")).items).toEqual(["Open in new tab"])
    cleanup()
    await openItems("Plain", false)
    const beside = screen.getByRole("menuitem", { name: "Open to the right" })
    expect(beside.getAttribute("aria-disabled")).toBe("true")
    expect(beside.getAttribute("aria-description")).toBe(
      "There is no room for another panel",
    )
  })

  it("deletes the row it is on", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    await chooseFrom(user, "Ideas", /Delete/)
    await waitFor(() => expect(setup.calls).toEqual(["trash Work/Ideas.typ"]))
  })
})

/** The folders the dialog lists, each with its path. */
const offered = () =>
  screen.queryAllByRole("listitem").map((entry) => entry.textContent)
const folderFilter = (name: string) =>
  screen.findByRole("textbox", { name: `Folder for ${name}` })

describe("Move file to…", () => {
  it("finds folders by name and by path, and moves the file to the one picked", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    await chooseFrom(user, "Plain", "Move file to…")
    const input = await folderFilter("Plain")
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(offered()).toEqual([
      "ArchiveArchive",
      "WorkWork",
      "ClientsWork/Clients",
    ])

    await user.keyboard("work/c")
    expect(offered()).toEqual(["ClientsWork/Clients"])
    await user.clear(input)
    await user.keyboard("clients{Enter}")
    await waitFor(() =>
      expect(setup.calls).toEqual(["move Plain.typ to Work/Clients"]),
    )
    await waitFor(() => expect(focused()).toBe("Plain"))
    expect(item("Plain").dataset.path).toBe("Work/Clients/Plain.typ")
  })

  it("offers the top of the vault by the vault's name, and not where the file is", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    await chooseFrom(user, "Ideas", "Move file to…")
    await folderFilter("Ideas")
    expect(offered()).toEqual([
      "NotesTop level",
      "ArchiveArchive",
      "ClientsWork/Clients",
    ])
    await user.keyboard("notes{Enter}")
    await waitFor(() =>
      expect(setup.calls).toEqual(["move Work/Ideas.typ to /"]),
    )
  })

  it("leaves out a folder itself and all it holds, and says when none is left", async () => {
    const setup = memoryVault([...files, "Work/Work.typ"])
    const { user } = await show(setup)
    await chooseFrom(user, "Work", "Move folder to…")
    await folderFilter("Work")
    expect(offered()).toEqual(["ArchiveArchive"])
    cleanup()

    const alone = memoryVault(["Work/", "Work/Clients/"])
    const again = await show(alone)
    await chooseFrom(again.user, "Work", "Move folder to…")
    await folderFilter("Work")
    expect(offered()).toEqual([])
    screen.getByText("There is no other folder to move it to")
  })

  it("lists hidden folders only while the tree shows them", async () => {
    const paths = [".drafts/", "Work/", "Plain.typ"]
    const { user } = await show(memoryVault(paths))
    await chooseFrom(user, "Plain", "Move file to…")
    await folderFilter("Plain")
    expect(offered()).toEqual(["WorkWork"])
    cleanup()

    const shown = await show(memoryVault(paths), { showHidden: true })
    await chooseFrom(shown.user, "Plain", "Move file to…")
    await folderFilter("Plain")
    expect(offered()).toEqual([".drafts.drafts", "WorkWork"])
  })

  it("goes back to the row on Escape, with nothing moved", async () => {
    const setup = memoryVault(files)
    const { user } = await show(setup)
    await chooseFrom(user, "Ideas", "Move file to…")
    await folderFilter("Ideas")
    await user.keyboard("{Escape}")
    await waitFor(() => expect(focused()).toBe("Ideas"))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(setup.calls).toEqual([])
  })

  it("cannot move a clone, as dragging cannot", async () => {
    await show(memoryVault(files, { clones: { "Work/Ideas.typ": "Archive" } }))
    fireEvent.contextMenu(item("Ideas, clone"))
    const move = await screen.findByRole("menuitem", { name: "Move file to…" })
    expect(move.getAttribute("aria-disabled")).toBe("true")
    expect(move.getAttribute("aria-description")).toBe(
      "Only the file itself can be moved, not its clone",
    )
  })

  it("moves a folder when asked for its folder note, from outside the tree", async () => {
    const actionsRef: { current: SidebarActions | undefined } = {
      current: undefined,
    }
    const setup = memoryVault([...files, "Work/Work.typ"])
    const { user } = await show(setup, { actionsRef })
    act(() => actionsRef.current?.moveEntry("Work/Work.typ"))
    await folderFilter("Work")
    await user.keyboard("{Enter}")
    await waitFor(() => expect(setup.calls).toEqual(["move Work to Archive"]))

    act(() => actionsRef.current?.moveEntry("Gone.typ"))
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Gone.typ is not in the file tree.",
    )
  })
})

describe("Dragging in the tree", () => {
  it("names the destination, for a folder or a file in it", async () => {
    const setup = memoryVault(files)
    await show(setup)
    const { over, drop } = drag("Plain")

    expect(over(item("Work"))).toEqual({
      hint: "Move Plain to Work",
      effect: "move",
    })
    expect(over(item("Acme")).hint).toBe("Move Plain to Clients")
    drop(item("Acme"))

    await waitFor(() =>
      expect(setup.calls).toEqual(["move Plain.typ to Work/Clients"]),
    )
    expect(hint()).toBe("")
  })

  it("moves to the top level from the space below the rows", async () => {
    const setup = memoryVault(files)
    await show(setup)
    const { over, drop } = drag("Ideas")
    const below = screen.getByRole("tree").parentElement as Element

    expect(over(below).hint).toBe("Move Ideas to the top level")
    drop(below)

    await waitFor(() =>
      expect(setup.calls).toEqual(["move Work/Ideas.typ to /"]),
    )
  })

  it("refuses the entry itself, what it holds and its own folder", async () => {
    const setup = memoryVault(files)
    await show(setup)
    const work = drag("Work")
    for (const name of ["Work", "Clients", "Acme"])
      expect(work.over(item(name))).toEqual({
        hint: "Work can't go inside itself",
        effect: "none",
      })
    expect(work.over(item("Plain")).hint).toBe(
      "Work is already at the top level",
    )
    work.drop(item("Clients"))
    work.end()

    const ideas = drag("Ideas")
    expect(ideas.over(item("Work"))).toEqual({
      hint: "Ideas is already in Work",
      effect: "none",
    })
    ideas.drop(item("Work"))
    expect(setup.calls).toEqual([])
  })

  it("opens a closed folder the drag rests on, and only then", async () => {
    const { user } = await show(memoryVault(files))
    await user.click(screen.getByRole("button", { name: "Close folder Work" }))
    vi.useFakeTimers()
    const { over } = drag("Plain")

    over(item("Work"))
    act(() => vi.advanceTimersByTime(OPEN_AFTER_MS - 50))
    over(item("Archive"))
    act(() => vi.advanceTimersByTime(OPEN_AFTER_MS))
    expect(names()).not.toContain("Ideas")

    over(item("Work"))
    act(() => vi.advanceTimersByTime(OPEN_AFTER_MS))
    expect(names()).toContain("Ideas")
  })

  it("leaves nothing behind when it is cancelled or leaves the tree", async () => {
    const setup = memoryVault(files)
    await show(setup)
    const { over, end } = drag("Ideas")
    over(item("Archive"))
    fireEvent.dragLeave(item("Archive"), { relatedTarget: document.body })
    expect(hint()).toBe("")

    over(item("Archive"))
    end()
    expect(hint()).toBe("")
    expect(setup.calls).toEqual([])
  })

  it("ignores drags that carry no vault path", async () => {
    await show(memoryVault(files))
    const data = { ...dataTransfer(), types: ["text/rocky-tab"] }
    const accepted = !fireEvent.dragOver(item("Work"), { dataTransfer: data })
    expect(accepted).toBe(false)
  })
})

describe("A press on the tree", () => {
  it("holds the rows in place while a file is deleted", async () => {
    const setup = memoryVault(files)
    let finish!: () => void
    const { opened, user } = await show(setup, {
      onBeforeTrash: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    })
    await user.click(screen.getByRole("button", { name: "Delete Ideas" }))
    const before = names()
    await user.pointer({ keys: "[MouseLeft>]", target: item("Plain") })
    await act(async () => finish())
    expect(names()).toEqual(before)

    await user.pointer({ keys: "[/MouseLeft]", target: item("Plain") })
    expect(opened).toEqual(["Plain.typ"])
    await waitFor(() => expect(names()).not.toContain("Ideas"))
  })

  it("holds the rows in place while it closes a name field", async () => {
    const { opened, user } = await show(memoryVault(files))
    await user.click(screen.getByRole("button", { name: "New folder" }))
    const label = { name: "Folder name" }
    await user.pointer({ keys: "[MouseLeft>]", target: item("Plain") })
    // It is above the row, which would move up without it.
    expect(screen.queryByRole("textbox", label)).not.toBeNull()

    await user.pointer({ keys: "[/MouseLeft]", target: item("Plain") })
    expect(opened).toEqual(["Plain.typ"])
    await waitFor(() => expect(screen.queryByRole("textbox", label)).toBeNull())
  })
})

describe("Asking again for a new folder", () => {
  it("starts over with an empty field that has the focus", async () => {
    const { user } = await show(memoryVault(files))
    const button = screen.getByRole("button", { name: "New folder" })
    await user.click(button)
    await user.keyboard("abc")
    await user.click(button)
    const reopened = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Folder name",
    })
    expect(reopened.value).toBe("")
    expect(document.activeElement).toBe(reopened)
  })
})

describe("A tree with nothing to show", () => {
  it("says the vault is empty and offers a note", async () => {
    const { user } = await show(memoryVault([]))
    expect(screen.getByText("This vault is empty.")).toBeTruthy()

    await user.click(screen.getByRole("button", { name: "Create a note" }))
    await user.keyboard("First{Enter}")

    await waitFor(() => expect(names()).toEqual(["First"]))
  })

  it("says when there are only files it cannot show", async () => {
    await show(memoryVault(["data.bin"]))
    expect(screen.getByText(/None of the files here can be shown/)).toBeTruthy()
  })

  it("says it is reading, then offers to try again when that fails", async () => {
    const setup = memoryVault(files, { broken: true })
    const user = userEvent.setup()
    render(
      <VaultSidebar
        client={setup.client}
        initialVault={{ kind: "folder", path: "/home/me/Notes" }}
        onOpenNote={() => {}}
      />,
    )
    expect(screen.getByText("Reading the files…")).toBeTruthy()
    expect(await screen.findByText("The files could not be read.")).toBeTruthy()

    setup.vault.broken = false
    await user.click(screen.getByRole("button", { name: "Try again" }))

    expect(await screen.findByRole("treeitem", { name: "Work" })).toBeTruthy()
  })
})

describe("New from template", () => {
  const paths = [
    ...files,
    "Templates/",
    "Templates/Meeting.typ",
    "Templates/Office/",
    "Templates/Office/Budget.xlsx",
    "Templates/.draft.typ",
  ]
  const on = { ...settings, enabledPlugins: ["templates", "spreadsheet"] }
  const command = "New from template…"
  async function choose(user: User, template: RegExp) {
    await screen.findByRole("dialog", { name: command })
    await user.click(screen.getByRole("button", { name: template }))
  }

  it("lists the templates, and makes a file of the same type in the folder", async () => {
    const setup = memoryVault(paths)
    const steps = setup.calls
    const { user, opened } = await show(setup, {
      settings: on,
      onBeforeCopy: async (path) => void steps.push(`save ${path}`),
      onNoteCreated: (path) => void steps.push(`made ${path}`),
    })
    await chooseFrom(user, "Work", command)
    await screen.findByRole("dialog", { name: command })
    expect(
      screen.getAllByRole("listitem").map((entry) => entry.textContent),
    ).toEqual(["MeetingMeeting.typ", "Budget.xlsxOffice/Budget.xlsx"])
    await choose(user, /^Meeting/)

    const newName = screen.getByRole("textbox", {
      name: "Name of the new file from Meeting",
    })
    expect(document.activeElement).toBe(newName)
    await user.type(newName, "Monday.typ{Enter}")

    await waitFor(() => expect(opened).toEqual(["Work/Monday.typ"]))
    expect(steps).toEqual([
      "save Templates/Meeting.typ",
      expect.stringMatching(
        /^Templates\/Meeting\.typ makes Work\/Monday\.typ on \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/,
      ),
      "made Work/Monday.typ",
    ])
    await waitFor(() => expect(names()).toContain("Monday"))
  })

  it("makes a file that is not a note, and opens it in its plugin", async () => {
    const setup = memoryVault([...paths, "Untitled.xlsx"])
    const shown: string[] = []
    const { user } = await show(setup, {
      settings: on,
      onOpenPluginFile: (file, plugin) =>
        void shown.push(`${plugin} ${file.path}`),
    })
    await newFile(user, command)
    await choose(user, /^Budget/)
    await user.keyboard("{Enter}")

    await waitFor(() => expect(shown).toEqual(["spreadsheet Untitled 2.xlsx"]))
  })

  it("says at the name what is wrong with the template", async () => {
    const setup = memoryVault(paths)
    const { user, opened } = await show(setup, { settings: on })
    await newFile(user, command)
    await choose(user, /^Meeting/)
    await user.keyboard("Broken{Enter}")

    expect((await screen.findByRole("alert")).textContent).toContain("line 3")
    expect(setup.calls).toEqual([])
    expect(opened).toEqual([])
  })

  it("fills it in with what its script gives, and makes nothing without", async () => {
    const setup = memoryVault(paths)
    const asked: [string, FileToFill][] = []
    const results = [
      async () => ({ now: "2026-03-07T14:05:09", values: '{"a":1}' }),
      async () => Promise.reject(new Error("Meeting.js failed")),
      async () => Promise.reject(new ScriptCancelled()),
    ]
    const { user } = await show(
      setup,
      { settings: on },
      {
        valuesFor: async (template, file) => {
          asked.push([template, file])
          return (await results.shift()?.()) ?? { now: "" }
        },
      },
    )
    const make = async (name: string) => {
      await chooseFrom(user, "Work", command)
      await choose(user, /^Meeting/)
      await user.keyboard(`${name}{Enter}`)
    }
    await make("Monday")
    const made =
      'Templates/Meeting.typ makes Work/Monday.typ on 2026-03-07T14:05:09 with {"a":1}'
    await waitFor(() => expect(setup.calls).toEqual([made]))
    expect(asked).toEqual([
      [
        "Templates/Meeting.typ",
        { title: "Monday", folder: "Work", path: "Work/Monday.typ" },
      ],
    ])

    await make("Friday")
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Meeting.js failed",
    )
    await user.keyboard("{Escape}")
    // Cancelling is no failure: the field goes, and that is all.
    await make("Sunday")
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull())
    expect(screen.queryByRole("alert")).toBeNull()
    expect(setup.calls).toEqual([made])
  })

  it("runs its script once, for a name that is free", async () => {
    const setup = memoryVault([...paths, "Untitled.typ", "Untitled 2.typ"])
    const asked: string[] = []
    const { user } = await show(
      setup,
      { settings: on },
      {
        valuesFor: async (_, { path }) => {
          asked.push(path)
          return { now: "now" }
        },
      },
    )
    await newFile(user, command)
    await choose(user, /^Meeting/)
    await user.keyboard("Plain{Enter}")
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Plain.typ already exists",
    )
    expect(asked).toEqual([])

    await user.clear(screen.getByRole("textbox"))
    await user.keyboard("{Enter}")
    await waitFor(() => expect(asked).toEqual(["Untitled 3.typ"]))
    await waitFor(() => expect(names()).toContain("Untitled 3"))
  })

  it("goes in the folder of the open file when asked from outside", async () => {
    const setup = memoryVault(paths)
    const actionsRef: { current: SidebarActions | undefined } = {
      current: undefined,
    }
    const roots: string[] = []
    const { user } = await show(setup, {
      settings: on,
      actionsRef,
      activePath: "Work/Clients/Acme.typ",
      onRootChange: (root) => void roots.push(root),
    })
    // Another folder has the selection.
    await user.click(item("Archive"))
    act(() => actionsRef.current?.newFromTemplate())
    await choose(user, /^Meeting/)
    await user.keyboard("Call{Enter}")

    await waitFor(() =>
      expect(setup.calls[0]).toContain("Work/Clients/Call.typ"),
    )
    expect(roots).toEqual([])
  })

  it("shows the whole vault when the tree does not have the folder", async () => {
    const setup = memoryVault(paths)
    const actionsRef: { current: SidebarActions | undefined } = {
      current: undefined,
    }
    const { user, update } = await show(setup, {
      settings: on,
      actionsRef,
      root: "Work",
      activePath: "Plain.typ",
      onRootChange: (root) => update({ root }),
    })
    act(() => actionsRef.current?.newFromTemplate())
    await choose(user, /^Meeting/)
    await user.keyboard("Call{Enter}")

    await waitFor(() => expect(setup.calls[0]).toContain("makes Call.typ"))
    expect(names()).toContain("Archive")
  })

  it("says how to make a template when there are none", async () => {
    const { user } = await show(memoryVault(files), {
      settings: { ...on, "templates.folder": "/Forms/" },
    })
    await chooseFrom(user, "Work", command)
    const dialog = await screen.findByRole("dialog", { name: command })

    expect(dialog.textContent).toContain("There are no templates")
    expect(dialog.textContent).toContain(
      "Put a file in a folder called “Forms”",
    )
    await user.keyboard("{Escape}")
    await waitFor(() => expect(focused()).toBe("Work"))
  })

  it("is not offered while its plugin is off", async () => {
    const { user } = await show(memoryVault(paths), { settings })
    await user.click(screen.getByRole("button", { name: "New file" }))
    await screen.findByRole("menuitem", { name: "Typst note" })
    expect(screen.queryByRole("menuitem", { name: command })).toBeNull()
    await user.keyboard("{Escape}")
    fireEvent.contextMenu(item("Work"))
    await screen.findByRole("menuitem", { name: "Folder" })
    expect(screen.queryByRole("menuitem", { name: command })).toBeNull()
  })
})
