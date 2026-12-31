import { undo } from "@codemirror/commands"
import { EditorView } from "@codemirror/view"
import {
  type Client,
  ClientError,
  type LinkRewrite,
  type PagePrinter,
  type SelectedFilesHost,
  type TreeNode,
  type VaultDelta,
  type WindowHost,
} from "@rocky/client"
import type { Engine, PdfExporter, PdfResult } from "@rocky/engine"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest"

import { App } from "./index.ts"
import { FRAME_FLUSH_TIMEOUT_MS } from "./plugin-frame.tsx"
import {
  BUILT_IN_PLUGINS,
  type PluginPlatform,
  validatePluginManifest,
} from "./plugins.ts"
import { dragTab, layOutWindow } from "./test-drag.ts"
import { framePort } from "./test-frame.ts"
import { openInNewTab, ribbon, splitPanel } from "./test-tools.ts"

// What an open tab may do to the files of a vault that changes under it:
// links updated by a rename, a folder that moves, a file written by another
// program, a vault that closes.

// Whole flows through the app take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => layOutWindow())
afterEach(cleanup)

const textRect = {
  x: 0,
  y: 0,
  top: 0,
  right: 10,
  bottom: 20,
  left: 0,
  width: 10,
  height: 20,
  toJSON: () => ({}),
} satisfies DOMRect
Object.defineProperties(Range.prototype, {
  getBoundingClientRect: { configurable: true, value: () => textRect },
  getClientRects: { configurable: true, value: () => [textRect] },
})

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

const isNote = (path: string) => /\.(typ|md|excalidraw)$/.test(path)
const encode = (text: string) => new TextEncoder().encode(text)
const LINK = /\[\[([^\]]+)\]\]|#link\("([^"]+)"\)/g

function mapped(path: string, from: string, to: string): string {
  if (path === from) return to
  return path.startsWith(`${from}/`) ? to + path.slice(from.length) : path
}

const SETTINGS = ".rocky.json"

/** The settings of a folder that shows `clones` too. */
const showing = (...clones: string[]) =>
  `{ "items": ${JSON.stringify(clones.map((path) => `/${path}`))} }\n`

/** What the settings `text` of a folder show that is elsewhere. */
const clonesIn = (text: string | undefined): string[] =>
  text === undefined
    ? []
    : (JSON.parse(text) as { items: string[] }).items.map((path) =>
        path.slice(1),
      )

const stem = (path: string) => path.replace(/\.(typ|md)$/, "")

/** A third-party plugin, allowed in a vault with a `Plan.board`. */
const BOARDS = JSON.stringify({
  id: "boards",
  name: "Boards",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "sandboxed-ui",
  entry: "index.html",
  permissions: ["vault:read", "vault:write"],
  contributes: {
    documentTypes: [
      {
        id: "board",
        name: "Board",
        extensions: [".board"],
        note: false,
        view: "frame",
      },
    ],
  },
})

/** The properties at the top of a note, in Typst notes too to keep it short. */
const HEADER = /^---\n((?:\w+: .*\n)*)---\n/

/** A vault in memory that renames, moves and updates links as the core does. */
function memoryVault(files: Record<string, string>) {
  const watchers = new Set<(delta: VaultDelta) => void>()
  const connections = new Set<(connected: boolean) => void>()
  // A server that is away answers nothing.
  let reachable = true
  const failing = new Set<string>()
  /** Runs before the call of that name does its work. */
  const before: Partial<Record<keyof Client, () => void | Promise<void>>> = {}
  let layout: string | null = null
  let enabledPlugins = [
    "image",
    "code",
    "markdown",
    "excalidraw",
    "boards",
    "board",
  ]
  let allowThirdPartyPlugins = "Plan.board" in files

  const renamedTo = (path: string, name: string) => {
    const folder = path.slice(0, path.lastIndexOf("/") + 1)
    const extension = path in files ? path.slice(path.lastIndexOf(".")) : ""
    return `${folder}${name.endsWith(extension) ? name : name + extension}`
  }
  const plan = (from: string, to: string): LinkRewrite[] =>
    Object.entries(files).flatMap(([path, text]) =>
      !isNote(path)
        ? []
        : [...text.matchAll(LINK)].flatMap((link) => {
            const target = link[1] ?? link[2]
            const next = mapped(target, stem(from), stem(to))
            if (next === target) return []
            const at = link.index + link[0].indexOf(target)
            return {
              note: mapped(path, from, to),
              from: at,
              to: at + target.length,
              oldTarget: target,
              newTarget: next,
            }
          }),
    )
  const move = (from: string, to: string) => {
    for (const path of Object.keys(files)) {
      const next = mapped(path, from, to)
      if (next === path) continue
      files[next] = files[path]
      delete files[path]
    }
    return to
  }
  const write = (path: string, text: string) => {
    if (failing.has(path)) throw new Error("disk full")
    files[path] = text
  }
  const tree = (folder = ""): TreeNode => {
    const prefix = folder && `${folder}/`
    const names = new Set(
      Object.keys(files)
        .filter((path) => path.startsWith(prefix))
        .map((path) => path.slice(prefix.length).split("/")[0]),
    )
    return {
      name: folder.slice(folder.lastIndexOf("/") + 1),
      path: folder,
      kind: "folder",
      children: [
        ...[...names].map((name): TreeNode => {
          const path = prefix + name
          return path in files
            ? {
                name,
                path,
                kind: isNote(path) ? "note" : "file",
                children: [],
              }
            : tree(path)
        }),
        ...clonesIn(files[prefix + SETTINGS]).map(
          (path): TreeNode => ({
            name: path.slice(path.lastIndexOf("/") + 1),
            path,
            kind: "note",
            clone: true,
            cloneParent: folder,
            children: [],
          }),
        ),
      ],
    }
  }

  const client: Client = {
    openVault: async () => {},
    tree: async () => {
      await before.tree?.()
      return tree()
    },
    readNote: async (path) => {
      await before.readNote?.()
      if (!(path in files)) throw new Error(`${path} is not there`)
      return files[path]
    },
    async writeNote(path, text) {
      await before.writeNote?.()
      // As the core does, it makes a note that is not there.
      write(path, text)
    },
    readFile: async (path) => (path in files ? encode(files[path]) : null),
    async writeFile(path, text) {
      await before.writeFile?.()
      if (!(path in files)) throw new Error(`${path} is not there`)
      write(path, text)
    },
    async writeFileBytes(path, bytes) {
      if (!(path in files)) throw new Error(`${path} is not there`)
      write(path, new TextDecoder().decode(bytes))
    },
    async rename(path, name) {
      await before.rename?.()
      return move(path, renamedTo(path, name))
    },
    moveTo: unused,
    renameRewrites: async (path, name) => plan(path, renamedTo(path, name)),
    moveRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    async applyLinkRewrites(rewrites) {
      await before.applyLinkRewrites?.()
      for (const {
        note,
        from,
        to,
        oldTarget,
        newTarget,
      } of rewrites.toReversed()) {
        const text = files[note]
        if (text.slice(from, to) !== oldTarget)
          throw new Error(`the link moved in ${note}`)
        files[note] = text.slice(0, from) + newTarget + text.slice(to)
      }
    },
    readProperties: async (text) => {
      const header = HEADER.exec(text)
      const lines = header ? header[1].split("\n").filter(Boolean) : []
      return {
        properties: lines.map((line) => {
          const [key, value] = line.split(": ")
          return { key, value }
        }),
        title: null,
        header: header && { from: 0, to: header[0].length },
        error: null,
      }
    },
    async writeProperties(text, properties) {
      await before.writeProperties?.()
      const lines = properties.map(({ key, value }) => `${key}: ${value}\n`)
      return `---\n${lines.join("")}---\n${text.replace(HEADER, "")}`
    },
    recentVaults: async () => [],
    hasSettings: async () => true,
    readSettings: async () => ({
      ignore: [],
      noteNameCollisions: "warn",
      linkTarget: "shortest",
      doubleBracket: false,
      showHiddenFiles: true,
      snippets: [],
      enabledPlugins,
      allowThirdPartyPlugins,
    }),
    writeSettings: async (settings) => {
      allowThirdPartyPlugins = settings.allowThirdPartyPlugins ?? false
      enabledPlugins = settings.enabledPlugins ?? enabledPlugins
    },
    listSnippets: async () => [],
    listPlugins: async () =>
      allowThirdPartyPlugins ? [{ id: "boards", manifest: BOARDS }] : [],
    readPluginFile: async () => "<p>the drawing page</p>",
    readLayout: async () => layout,
    writeLayout: async (text) => {
      layout = text
    },
    trashed: async () => ({ system: false, entries: [] }),
    restore: unused,
    createNote: unused,
    createFile: unused,
    async copyFile(path) {
      const copy = path.replace(/\.[^.]*$/, " 1$&")
      files[copy] = files[path]
      return copy
    },
    createFromTemplate: unused,
    insertTemplate: unused,
    createFolder: unused,
    async createChildNote(path, name) {
      const parent = `${stem(path)}/${path}`
      const rewrites = plan(path, parent)
      move(path, parent)
      const child = `${stem(path)}/${name}.typ`
      files[child] = ""
      return { path: child, parent, rewrites }
    },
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
    listNotes: async () =>
      Object.keys(files)
        .filter(isNote)
        .map((path) => ({ path, title: null, aliases: [] })),
    async trash(path) {
      for (const at of Object.keys(files))
        if (mapped(at, path, "") !== at) delete files[at]
    },
    addClone: unused,
    async removeClone(path, parent) {
      await before.removeClone?.()
      const settings = `${parent}/${SETTINGS}`
      const kept = clonesIn(files[settings]).filter((one) => one !== path)
      write(settings, showing(...kept))
    },
    resolveLink: async () => ({ status: "missing", heading: null }),
    linkTarget: unused,
    noteHeadings: async () => [],
    search: unused,
    pendingText: async () => [],
    contentHash: async () => "hash",
    setText: async () => undefined,
    clearText: async () => undefined,
    backlinks: async () => [],
    sheetBacklinks: async () => [],
    unreadLinks: async () => [],
    unreadable: async () => [],
    usedBy: async () => [],
    dependents: async () => [],
    watchVault(onDelta) {
      watchers.add(onDelta)
      return () => watchers.delete(onDelta)
    },
    watchConnection(onChange) {
      connections.add(onChange)
      return () => connections.delete(onChange)
    },
    dispose() {},
  }
  // Calls run in the order they are made, as in every transport.
  let queue: Promise<unknown> = Promise.resolve()
  for (const [name, call] of Object.entries(client)) {
    if (name.startsWith("watch") || name === "dispose") continue
    const run = call as (...args: unknown[]) => Promise<unknown>
    Object.assign(client, {
      [name]: (...args: unknown[]) => {
        const result = queue.then(() => {
          if (!reachable) throw new ClientError("Unreachable", "no answer")
          return run(...args)
        })
        queue = result.catch(() => {})
        return result
      },
    })
  }
  return {
    client,
    files,
    before,
    failing,
    layout: () => layout,
    watched: () => watchers.size > 0,
    async connection(connected: boolean) {
      reachable = connected
      await act(async () => {
        for (const watch of connections) watch(connected)
        if (!connected) return
        for (const watch of watchers)
          watch({ added: [], removed: [], changed: [""] })
      })
    },
    /** Another program writes `text` at `path`, and the watcher sees it. */
    async changedOutside(path: string, text: string) {
      files[path] = text
      await act(async () => {
        for (const watch of watchers)
          watch({ added: [], removed: [], changed: [path] })
      })
    },
  }
}

const engine: Engine = {
  compile: async () => ({ frames: [], defs: null, diagnostics: [] }),
  highlight: async () => [],
  prose: async () => [],
  complete: async () => null,
  hover: async () => null,
  configure: async () => {},
  invalidate: async () => [],
  dispose() {},
}

const framePages = {
  excalidraw: async () => ({
    "index.html": "<html><body><p>the drawing page</p></body></html>",
  }),
  board: async () => ({
    "index.html": "<html><body><p>the board's page</p></body></html>",
  }),
}

/** A plugin with a tool of its own, whose page may write in the vault. */
const board = validatePluginManifest({
  id: "board",
  name: "Board",
  version: "1.0.0",
  apiVersion: 1,
  platforms: ["desktop", "web", "android"],
  tier: "sandboxed-ui",
  permissions: ["vault:write"],
  contributes: {
    documentTypes: [],
    tools: [
      { id: "board", name: "Board", defaultEdge: "right", view: "frame" },
    ],
  },
})

type Vault = ReturnType<typeof memoryVault>
type User = ReturnType<typeof userEvent.setup>

async function start(
  vault: Vault,
  selectedFiles?: SelectedFilesHost,
  appWindow?: WindowHost,
  toolPlugins = [board],
  platform?: PluginPlatform,
  makePdf?: PdfExporter,
  pagePrinter?: PagePrinter,
): Promise<User> {
  const user = userEvent.setup()
  render(
    <App
      client={vault.client}
      engine={engine}
      pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
      framePages={framePages}
      plugins={[...BUILT_IN_PLUGINS, ...toolPlugins]}
      selectedFiles={selectedFiles}
      appWindow={appWindow}
      platform={platform}
      makePdf={makePdf}
      pagePrinter={pagePrinter}
    />,
  )
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
  const expand = screen.getByRole("button", { name: "Expand all" })
  if (!(expand as HTMLButtonElement).disabled) await user.click(expand)
  return user
}

const tree = () => within(screen.getByRole("navigation", { name: "Vault" }))

async function openFromTree(user: User, name: string) {
  await openInNewTab(user, await tree().findByRole("button", { name }))
}

async function command(user: User, name: RegExp) {
  await user.keyboard("{Control>}p{/Control}")
  await user.click(await screen.findByRole("button", { name }))
}

/** Every editor on screen that holds `text`, once there is one. */
async function editorWith(text: string): Promise<EditorView> {
  return waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".cm-editor")]
      .flatMap((dom) => EditorView.findFromDOM(dom) ?? [])
      .find((view) => view.state.doc.toString().includes(text))
    if (!found) throw new Error(`no editor holds ${text}`)
    return found
  })
}

function typeAtEnd(view: EditorView, text: string) {
  const { length } = view.state.doc
  view.dispatch({
    changes: { from: length, insert: text },
    selection: { anchor: length + text.length },
    userEvent: "input.type",
  })
}

async function rename(user: User, from: string, to: string) {
  await user.click(tree().getByRole("button", { name: `Rename ${from}` }))
  const field = tree().getByRole("textbox", { name: `New name for ${from}` })
  await user.clear(field)
  await user.type(field, `${to}{Enter}`)
}

/** Removes the first of the clones of `name` in the tree. */
async function unlink(user: User, name: string) {
  const [first] = tree().getAllByRole("button", {
    name: `Remove clone ${name}`,
  })
  await user.click(first)
}

async function updateLinks(user: User) {
  await user.click(await screen.findByRole("button", { name: "Update links" }))
}

/** The kinds of tab that hold a linking note's text, and how to open one. */
const LINKING = [
  {
    kind: "Markdown",
    path: "Home.md",
    text: "See [[Ideas]] and\n",
    linked: "See [[Thoughts]] and\n",
    open: (user: User) => openFromTree(user, "Home"),
  },
  {
    kind: "Typst",
    path: "Home.typ",
    text: 'See #link("Ideas") and\n',
    linked: 'See #link("Thoughts") and\n',
    open: (user: User) => openFromTree(user, "Home"),
  },
  {
    kind: "raw source",
    path: "Home.typ",
    text: 'See #link("Ideas") and\n',
    linked: 'See #link("Thoughts") and\n',
    open: async (user: User) => {
      await openFromTree(user, "Home")
      await editorWith("See")
      await command(user, /as source/)
      await screen.findByRole("tab", { name: /Home\.typ/ })
      await waitFor(() =>
        expect(document.querySelector("[data-code-editor]")).toBeTruthy(),
      )
    },
  },
]

describe("a clone removed while its folder's settings are open", () => {
  const file = `Work/${SETTINGS}`
  /** Opens the settings of the folder Work as text. */
  const openSettings = async (user: User) => {
    await openFromTree(user, SETTINGS)
    return editorWith("items")
  }
  const vaultOf = () =>
    memoryVault({
      "Home.md": "= Home\n",
      "Ideas.md": "= Ideas\n",
      [file]: showing("Home.md", "Ideas.md"),
    })

  it("stays removed after the tab's next save", async () => {
    const vault = vaultOf()
    const user = await start(vault)
    const view = await openSettings(user)

    await unlink(user, "Home")
    await waitFor(() =>
      expect(tree().getAllByText("Clone", { exact: true })).toHaveLength(1),
    )
    typeAtEnd(view, " ")

    await waitFor(() =>
      expect(vault.files[file]).toBe(`${showing("Ideas.md")} `),
    )
    expect(vault.files["Home.md"]).toBe("= Home\n")
  })

  it("keeps an edit that was not saved yet", async () => {
    const vault = vaultOf()
    const user = await start(vault)
    const view = await openSettings(user)
    vault.before.removeClone = () => typeAtEnd(view, " ")

    await unlink(user, "Home")

    await waitFor(() =>
      expect(vault.files[file]).toBe(`${showing("Ideas.md")} `),
    )
  })
})

describe.each(LINKING)(
  "links updated under an open $kind tab",
  ({ path, text, linked, open }) => {
    const vaultOf = () =>
      memoryVault({ [path]: text, "Ideas.typ": "= Ideas\n" })

    it("reach the tab, whose next save keeps them", async () => {
      const vault = vaultOf()
      const user = await start(vault)
      await open(user)
      const view = await editorWith("See")
      act(() => typeAtEnd(view, "one"))
      await waitFor(() => expect(vault.files[path]).toBe(`${text}one`))
      act(() => view.dispatch({ selection: { anchor: text.length + 2 } }))

      await rename(user, "Ideas", "Thoughts")
      await updateLinks(user)

      await waitFor(() =>
        expect(view.state.doc.toString()).toBe(`${linked}one`),
      )
      expect(view.dom.isConnected).toBe(true)
      expect(view.state.selection.main.head).toBe(linked.length + 2)
      act(() => typeAtEnd(view, " two"))
      await waitFor(() => expect(vault.files[path]).toBe(`${linked}one two`))

      // Undoing goes through what was typed, and leaves the links.
      act(() => void undo(view))
      act(() => void undo(view))
      expect(view.state.doc.toString()).toBe(linked)
    })

    it("and what is typed meanwhile are both kept", async () => {
      const vault = vaultOf()
      const user = await start(vault)
      await open(user)
      const view = await editorWith("See")
      vault.before.applyLinkRewrites = async () => {
        act(() => typeAtEnd(view, "typed"))
        // Longer than an autosave waits.
        await new Promise((resolve) => setTimeout(resolve, 600))
      }

      await rename(user, "Ideas", "Thoughts")
      await updateLinks(user)

      await waitFor(() => expect(vault.files[path]).toBe(`${linked}typed`), {
        timeout: 3000,
      })
      expect(view.state.doc.toString()).toBe(`${linked}typed`)
    })

    it("and an edit that could not be saved are both kept", async () => {
      const vault = vaultOf()
      const user = await start(vault)
      await open(user)
      const view = await editorWith("See")
      vault.failing.add(path)
      act(() => typeAtEnd(view, "typed"))
      await screen.findByText(/disk full/)

      await rename(user, "Ideas", "Thoughts")
      await updateLinks(user)
      await waitFor(() =>
        expect(view.state.doc.toString()).toBe(`${linked}typed`),
      )
      vault.failing.clear()
      act(() => typeAtEnd(view, "!"))

      await waitFor(() => expect(vault.files[path]).toBe(`${linked}typed!`))
    })
  },
)

describe("links updated under tabs that are not in use", () => {
  it("reach a Typst note behind another tab", async () => {
    const vault = memoryVault({
      "Home.typ": '#link("Ideas")\n',
      "Ideas.typ": "= Ideas\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Home")
    await editorWith("Ideas")
    await openFromTree(user, "Other")
    await editorWith("= Other")

    await rename(user, "Ideas", "Thoughts")
    await updateLinks(user)
    await waitFor(() => expect(vault.files["Home.typ"]).toContain("Thoughts"))
    // Closing the tab in front shows the one behind as it was left.
    await user.click(screen.getByRole("button", { name: "Close Other" }))

    const view = await editorWith("#link")
    expect(view.state.doc.toString()).toBe('#link("Thoughts")\n')
  })

  it("reach every panel of a split", async () => {
    const vault = memoryVault({
      "Home.typ": '#link("Ideas")\n',
      "Index.md": "To [[Ideas]]\n",
      "Ideas.typ": "= Ideas\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Home")
    const home = await editorWith("#link")
    await splitPanel(user)
    await openFromTree(user, "Index")
    const index = await editorWith("To [[")

    await rename(user, "Ideas", "Thoughts")
    await updateLinks(user)

    await waitFor(() => {
      expect(home.state.doc.toString()).toBe('#link("Thoughts")\n')
      expect(index.state.doc.toString()).toBe("To [[Thoughts]]\n")
    })
    act(() => typeAtEnd(home, "a"))
    act(() => typeAtEnd(index, "b"))
    await waitFor(() => {
      expect(vault.files["Home.typ"]).toBe('#link("Thoughts")\na')
      expect(vault.files["Index.md"]).toBe("To [[Thoughts]]\nb")
    })
  })

  it("a Typst note comes back from behind another tab as it was saved", async () => {
    const vault = memoryVault({
      "Home.typ": "= Home\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Home")
    const before = await editorWith("= Home")
    act(() => typeAtEnd(before, "typed"))
    await openFromTree(user, "Other")
    await editorWith("= Other")
    await user.click(screen.getByRole("button", { name: "Close Other" }))
    const view = await editorWith("= Home")
    expect(view.state.doc.toString()).toBe("= Home\ntyped")
  })
})

async function makeChild(user: User) {
  fireEvent.contextMenu(tree().getByRole("treeitem", { name: "Ideas" }))
  await user.click(
    await screen.findByRole("menuitem", { name: "New note inside" }),
  )
  await user.type(await tree().findByRole("textbox"), "One{Enter}")
}

describe("a note's first child, which moves the note", () => {
  const HOME = 'To #link("Ideas")\n'
  it("updates links in open tabs, which keep them and their edits", async () => {
    const vault = memoryVault({
      "Home.typ": HOME,
      "Index.md": "See [[Ideas]]\n",
      "Ideas.typ": 'Back to #link("Ideas")\n',
    })
    const user = await start(vault)
    await openFromTree(user, "Ideas")
    await editorWith("Back")
    await openFromTree(user, "Home")
    await editorWith("To ")
    await splitPanel(user)
    await openFromTree(user, "Index")
    const index = await editorWith("See")
    vault.before.applyLinkRewrites = async () => {
      act(() => typeAtEnd(index, "typed"))
      await new Promise((resolve) => setTimeout(resolve, 600))
    }

    await makeChild(user)

    const linked = "See [[Ideas/Ideas]]\ntyped"
    await waitFor(() => expect(vault.files["Index.md"]).toBe(linked), {
      timeout: 3000,
    })
    const home = await editorWith("To ")
    act(() => typeAtEnd(home, "more"))
    await waitFor(() =>
      expect(vault.files["Home.typ"]).toBe('To #link("Ideas/Ideas")\nmore'),
    )
    await user.click(screen.getByRole("tab", { name: "Ideas" }))
    const parent = await editorWith("Back")
    act(() => typeAtEnd(parent, "more"))
    await waitFor(() =>
      expect(vault.files["Ideas/Ideas.typ"]).toBe(
        'Back to #link("Ideas/Ideas")\nmore',
      ),
    )
    expect(vault.files["Ideas.typ"]).toBeUndefined()
  })

  it("is made even when a link cannot be updated", async () => {
    const vault = memoryVault({ "Home.typ": HOME, "Ideas.typ": "= Ideas\n" })
    const user = await start(vault)
    vault.before.applyLinkRewrites = () => {
      throw new Error("Home.typ is locked")
    }
    await makeChild(user)
    expect(await screen.findByText(/Home\.typ is locked/)).toBeTruthy()
    expect(await screen.findByRole("tab", { name: "One" })).toBeTruthy()
  })
})

describe("a folder renamed around open files", () => {
  const FILES = [
    { kind: "Typst note", name: "Plan", path: "Plan.typ" },
    { kind: "Markdown note", name: "Plan", path: "Plan.md" },
    { kind: "code file", name: "plan.rs", path: "plan.rs" },
  ]

  it.each(FILES)(
    "a $kind deep inside is saved in its new place",
    async ({ name, path }) => {
      const vault = memoryVault({ [`Work/2024/${path}`]: "text\n" })
      const user = await start(vault)
      await openFromTree(user, name)
      const first = await editorWith("text")
      act(() => typeAtEnd(first, "one"))
      await waitFor(() =>
        expect(vault.files[`Work/2024/${path}`]).toBe("text\none"),
      )

      await rename(user, "Work", "Jobs")

      await waitFor(() =>
        expect(Object.keys(vault.files)).toEqual([`Jobs/2024/${path}`]),
      )
      await waitFor(() => expect(first.dom.isConnected).toBe(false))
      const view = await editorWith("text")
      expect(view.state.doc.toString()).toBe("text\none")
      act(() => typeAtEnd(view, " two"))
      await waitFor(() =>
        expect(vault.files).toEqual({ [`Jobs/2024/${path}`]: "text\none two" }),
      )
      await waitFor(
        () => expect(vault.layout()).toContain(`Jobs/2024/${path}`),
        {
          timeout: 3000,
        },
      )
      expect(vault.layout()).not.toContain("Work/")
    },
  )

  it.each(FILES)(
    "a $kind keeps what is typed as the folder moves",
    async ({ name, path }) => {
      const vault = memoryVault({ [`Work/2024/${path}`]: "text\n" })
      const user = await start(vault)
      await openFromTree(user, name)
      const first = await editorWith("text")
      vault.before.rename = async () => {
        act(() => typeAtEnd(first, "typed"))
        await new Promise((resolve) => setTimeout(resolve, 600))
      }

      await rename(user, "Work", "Jobs")

      await waitFor(
        () =>
          expect(vault.files).toEqual({ [`Jobs/2024/${path}`]: "text\ntyped" }),
        { timeout: 3000 },
      )
      await waitFor(() => expect(first.dom.isConnected).toBe(false))
      const view = await editorWith("text")
      expect(view.state.doc.toString()).toBe("text\ntyped")
    },
  )
})

describe("a tab that moves or closes with its edits not saved", () => {
  it("a Typst note takes an edit that fails to save to its next panel", async () => {
    const vault = memoryVault({
      "Plan.typ": "text\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Plan")
    const first = await editorWith("text")
    vault.failing.add("Plan.typ")
    act(() => typeAtEnd(first, "typed"))
    await screen.findByText(/disk full/)

    dragTab(screen.getByRole("tab", { name: "Plan" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    await waitFor(() => expect(first.dom.isConnected).toBe(false))
    const view = await editorWith("text")
    expect(view.state.doc.toString()).toBe("text\ntyped")
    const retry = await screen.findByRole("button", { name: "Try again" })
    vault.failing.clear()
    await user.click(retry)
    await waitFor(() => expect(vault.files["Plan.typ"]).toBe("text\ntyped"))
  })

  it("links updated right after reach it once", async () => {
    const vault = memoryVault({
      "Home.typ": '#link("Ideas")',
      "Ideas.typ": "= Ideas\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Home")
    const first = await editorWith("#link")
    act(() => typeAtEnd(first, " typed"))
    dragTab(screen.getByRole("tab", { name: "Home" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    await waitFor(() => expect(first.dom.isConnected).toBe(false))
    const view = await editorWith("#link")

    await rename(user, "Ideas", "Thoughts")
    await updateLinks(user)

    const text = '#link("Thoughts") typed'
    await waitFor(() => expect(view.state.doc.toString()).toBe(text))
    act(() => typeAtEnd(view, "!"))
    await waitFor(() => expect(vault.files["Home.typ"]).toBe(`${text}!`))
  })

  it.each(["Plan.typ", "Plan.md"])(
    "%s, left as its folder moves, is saved in its new place",
    async (path) => {
      const vault = memoryVault({
        [`Work/${path}`]: "text\n",
        "Drawings/Sketch.excalidraw": "one",
      })
      const user = await start(vault)
      await openFromTree(user, "Plan")
      const view = await editorWith("text")
      vault.before.rename = async () => {
        act(() => typeAtEnd(view, "typed"))
        await act(async () =>
          screen.getByRole("button", { name: /^Close Plan/ }).click(),
        )
      }
      await rename(user, "Work", "Jobs")
      // It closes under its new name, once its edit is there.
      await waitFor(() =>
        expect(screen.queryByRole("tab", { name: "Plan" })).toBeNull(),
      )
      await waitFor(() =>
        expect(vault.files).toEqual({
          [`Jobs/${path}`]: "text\ntyped",
          "Drawings/Sketch.excalidraw": "one",
        }),
      )
    },
  )
})

const nothing = () => {}
const textOf = (view: EditorView) => view.state.doc.toString()

async function editorIn(selector: "note" | "source"): Promise<EditorView> {
  return waitFor(() => {
    const dom = [...document.querySelectorAll<HTMLElement>(".cm-editor")].find(
      (each) =>
        (each.closest("[data-code-editor]") !== null) ===
        (selector === "source"),
    )
    const view = dom && EditorView.findFromDOM(dom)
    if (!view) throw new Error(`no ${selector} editor`)
    return view
  })
}

const sourceEditor = () => editorIn("source")
const noteEditor = () => editorIn("note")

/** Opens Plan and, in a panel beside it, its source. */
async function openBoth(user: User) {
  await openFromTree(user, "Plan")
  await editorWith("text")
  await command(user, /as source/)
  await sourceEditor()
  dragTab(screen.getByRole("tab", { name: "Plan.typ" }), {
    panel: screen.getByRole("region", { name: "Panel 1" }),
    at: "right",
  })
  await screen.findByRole("region", { name: "Panel 2" })
  const note = await noteEditor()
  return { note, source: await sourceEditor() }
}

describe("a file opened again right after typing", () => {
  it.each(["Plan.typ", "Plan.md", "plan.txt"])(
    "%s keeps what was typed, in its tab and on disk",
    async (path) => {
      const vault = memoryVault({ [path]: "text\n" })
      const user = await start(vault)
      const name = path.replace(/\.(typ|md)$/, "")
      await openFromTree(user, name)
      const view = await editorWith("text")
      act(() => typeAtEnd(view, "typed"))
      await openFromTree(user, name)
      expect(textOf(await editorWith("text"))).toBe("text\ntyped")
      act(() => typeAtEnd(view, "!"))
      await waitFor(() => expect(vault.files[path]).toBe("text\ntyped!"))
      expect(textOf(view)).toBe("text\ntyped!")
    },
  )

  it("a note shows what was just typed in its source", async () => {
    const vault = memoryVault({
      "Plan.typ": "text\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    const { source } = await openBoth(user)
    // Behind another tab, the note is opened anew by the click.
    await user.click(screen.getByRole("tab", { name: "Plan" }))
    await openFromTree(user, "Other")
    await editorWith("= Other")
    act(() => typeAtEnd(source, "typed"))
    await openFromTree(user, "Plan")
    const note = await noteEditor()
    await waitFor(async () =>
      expect(textOf(await noteEditor())).toContain("text"),
    )
    expect(textOf(note)).toBe("text\ntyped")
  })

  it("a source shows what was just typed in its note", async () => {
    const vault = memoryVault({ "Plan.typ": "text\n" })
    const user = await start(vault)
    const { note, source } = await openBoth(user)
    await user.click(screen.getByRole("tab", { name: "Plan" }))
    act(() => typeAtEnd(note, "typed"))
    await command(user, /as source/)
    await waitFor(() => expect(textOf(source)).toBe("text\ntyped"), {
      // Sooner than an autosave.
      timeout: 300,
    })
  })

  it.each(["note", "source"] as const)(
    "a note and its source, typed in at once, %s first, keep both edits",
    async (first) => {
      const vault = memoryVault({ "Plan.typ": "one\ntext\nthree\n" })
      const user = await start(vault)
      const { note, source } = await openBoth(user)
      const early = first === "note" ? note : source
      const late = first === "note" ? source : note
      act(() =>
        early.dispatch({
          changes: { from: 0, insert: "EARLY " },
          userEvent: "input.type",
        }),
      )
      await new Promise((resolve) => setTimeout(resolve, 200))
      act(() => typeAtEnd(late, "late"))
      const both = "EARLY one\ntext\nthree\nlate"
      await waitFor(() => expect(vault.files["Plan.typ"]).toBe(both), {
        timeout: 3000,
      })
      await waitFor(() => expect(textOf(note)).toBe(both))
      await waitFor(() => expect(textOf(source)).toBe(both))
    },
  )

  it("edits on one line of a note and its source are both kept, with the cursor", async () => {
    const vault = memoryVault({ "Plan.typ": "one text three\n" })
    const user = await start(vault)
    const { note, source } = await openBoth(user)
    act(() =>
      note.dispatch({
        changes: { from: 0, to: 3, insert: "FIRST" },
        userEvent: "input.type",
      }),
    )
    act(() =>
      source.dispatch({
        changes: { from: 9, to: 14, insert: "LAST" },
        selection: { anchor: 6 },
        userEvent: "input.type",
      }),
    )
    const both = "FIRST text LAST\n"
    await waitFor(() => expect(vault.files["Plan.typ"]).toBe(both), {
      timeout: 3000,
    })
    await waitFor(() => expect(textOf(note)).toBe(both))
    expect(textOf(source)).toBe(both)
    expect(source.state.selection.main.head).toBe("FIRST te".length)
  })

  it.each(["Plan.typ", "Plan.md"])(
    "%s, asked for while its tab closes, opens again",
    async (path) => {
      const vault = memoryVault({ [path]: "text\n", "Other.typ": "= Other\n" })
      const user = await start(vault)
      await openFromTree(user, "Other")
      await openFromTree(user, "Plan")
      const view = await editorWith("text")
      let land = nothing
      const slow = () =>
        new Promise<void>((resolve) => {
          land = resolve
        })
      vault.before.writeNote = slow
      vault.before.writeFile = slow
      act(() => typeAtEnd(view, "typed"))
      await user.click(screen.getByRole("button", { name: /^Close Plan/ }))
      await openFromTree(user, "Plan")
      await act(async () => land())
      await waitFor(() => expect(vault.files[path]).toBe("text\ntyped"))
      // What the save lets go on has gone on.
      await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
      expect(screen.getByRole("tab", { name: /^Plan/ })).toBeTruthy()
      expect(textOf(await editorWith("text"))).toBe("text\ntyped")
    },
  )

  it("a note another program changes as it opens has the new text", async () => {
    const vault = memoryVault({ "Plan.typ": "text\n", "Other.md": "other\n" })
    const user = await start(vault)
    await openFromTree(user, "Other")
    const other = await editorWith("other")
    let land = nothing
    vault.before.writeFile = () =>
      new Promise<void>((resolve) => {
        land = resolve
      })
    // Plan is read, and then waits for the tab it covers.
    act(() => typeAtEnd(other, "typed"))
    await openFromTree(user, "Plan")
    await screen.findByText("Saving…")
    await vault.changedOutside("Plan.typ", "newer text\n")
    await act(async () => land())
    expect(textOf(await editorWith("text"))).toBe("newer text\n")
  })

  it("an edit made while the other tab's save is under way is kept", async () => {
    const vault = memoryVault({ "Plan.typ": "one\ntext\nthree\n" })
    const user = await start(vault)
    const { note, source } = await openBoth(user)
    let land = nothing
    vault.before.writeNote = () =>
      new Promise<void>((resolve) => {
        land = resolve
      })
    act(() =>
      note.dispatch({
        changes: { from: 0, insert: "NOTE " },
        userEvent: "input.type",
      }),
    )
    await screen.findByText("Saving…")
    act(() => typeAtEnd(source, "source"))
    // Both saves are now on their way, the source's without the note's edit.
    await waitFor(() => expect(screen.getAllByText("Saving…")).toHaveLength(2))
    vault.before.writeNote = undefined
    await act(async () => land())
    const both = "NOTE one\ntext\nthree\nsource"
    await waitFor(() => expect(vault.files["Plan.typ"]).toBe(both), {
      timeout: 3000,
    })
    await waitFor(() => expect(textOf(note)).toBe(both))
    await waitFor(() => expect(textOf(source)).toBe(both))
  })

  it("a save that lands as the note opens is not undone", async () => {
    const vault = memoryVault({
      "Plan.typ": "text\n",
      "Other.md": "other\n",
    })
    const user = await start(vault)
    const { source } = await openBoth(user)
    await user.click(screen.getByRole("tab", { name: "Plan" }))
    await openFromTree(user, "Other")
    const other = await editorWith("other")
    // The note opens only once the tab it covers has nothing left to save:
    // here, after its second save, and the source's comes before that one.
    let land = nothing
    vault.before.writeFile = () =>
      new Promise<void>((resolve) => {
        land = resolve
      })
    act(() => typeAtEnd(other, "one"))
    await openFromTree(user, "Plan")
    act(() => typeAtEnd(source, "typed"))
    await waitFor(() => expect(screen.getAllByText("Saving…")).toHaveLength(2))
    act(() => typeAtEnd(other, "two"))
    vault.before.writeFile = undefined
    await act(async () => land())
    await waitFor(() => expect(vault.files["Other.md"]).toBe("other\nonetwo"))
    expect(vault.files["Plan.typ"]).toBe("text\ntyped")
    expect(textOf(await noteEditor())).toBe("text\ntyped")
  })

  it.each(["Home.typ", "Home.md"])(
    "%s, opened as its folder moves, opens in its new place",
    async (path) => {
      const vault = memoryVault({ [`Work/${path}`]: "text\n" })
      const user = await start(vault)
      let release = nothing
      vault.before.rename = () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
      await rename(user, "Work", "Jobs")
      await openFromTree(user, "Home")
      vault.before.rename = undefined
      await act(async () => release())
      const view = await editorWith("text")
      act(() => typeAtEnd(view, "typed"))
      await waitFor(() =>
        expect(vault.files).toEqual({ [`Jobs/${path}`]: "text\ntyped" }),
      )
    },
  )
})

const DRAWING = "Work/Sketch.excalidraw"

/** Opens the drawing and speaks for its page. */
async function openDrawing(user: User) {
  await openFromTree(user, "Sketch")
  return page()
}

async function page(title = /Excalidraw/, text = "the drawing page") {
  const frame = (await screen.findByTitle(title)) as HTMLIFrameElement
  await waitFor(() => expect(frame.srcdoc).toContain(text))
  const win = frame.contentWindow as Window
  const post = vi.spyOn(win, "postMessage")
  const say = (data: object, ports?: MessagePort[]) =>
    act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { rocky: 1, ...data },
          source: win,
          ports,
        }),
      )
    })
  const port = framePort()
  const ask = (data: object) => act(async () => port.call(data))
  let id = 0
  const call = async (method: string, params: object) => {
    const request = `call-${++id}`
    await ask({ rocky: 1, id: request, method, params })
    return waitFor(() => {
      const answer = port.heard.mock.calls
        .map(([message]) => message as { id?: string; error?: unknown })
        .find((message) => message.id === request)
      if (!answer) throw new Error("no answer yet")
      return answer as { result?: unknown; error?: { message: string } }
    })
  }
  await say({ event: "ready" }, [port.port])
  await ask({ rocky: 1, event: "loaded" })
  return { frame, say, ask, call, post, heard: port.heard }
}

describe("a drawing open in a tab", () => {
  it("shows the file again when another program changes it", async () => {
    const vault = memoryVault({ [DRAWING]: "one" })
    const user = await start(vault)
    const { frame, ask, call } = await openDrawing(user)
    expect((await call("vault.read", { path: DRAWING })).result).toBe("one")

    await vault.changedOutside(DRAWING, "newer")

    await waitFor(() => expect(frame.isConnected).toBe(false))
    // What the old page still sends is no longer heard.
    await ask({
      rocky: 1,
      id: "late",
      method: "vault.write",
      params: { path: DRAWING, text: "stale" },
    })
    const next = await page()
    expect((await next.call("vault.read", { path: DRAWING })).result).toBe(
      "newer",
    )
    expect(vault.files[DRAWING]).toBe("newer")
  })

  it("stays as it is after its own saves", async () => {
    const vault = memoryVault({ [DRAWING]: "one" })
    const user = await start(vault)
    const { frame, call } = await openDrawing(user)
    await call("vault.read", { path: DRAWING })
    await call("vault.write", { path: DRAWING, text: "two" })
    // A copy, as the encoder's may be of another realm here.
    const bytes = new Uint8Array(encode("three"))
    const saved = await call("vault.writeBytes", { path: DRAWING, bytes })
    expect(saved.error).toBeUndefined()
    // The watcher may tell of them too.
    await vault.changedOutside(DRAWING, "three")
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(vault.files[DRAWING]).toBe("three")
    expect(frame.isConnected).toBe(true)
  })

  it("goes on in the same page when its folder is renamed", async () => {
    const vault = memoryVault({ [DRAWING]: "one" })
    const user = await start(vault)
    const { frame, say, ask, call, post } = await openDrawing(user)
    await call("vault.read", { path: DRAWING })
    vault.before.rename = () =>
      ask({
        rocky: 1,
        id: "meanwhile",
        method: "vault.write",
        params: { path: DRAWING, text: "two" },
      })

    await rename(user, "Work", "Jobs")

    await waitFor(() =>
      expect(vault.files).toEqual({ "Jobs/Sketch.excalidraw": "two" }),
    )
    expect(frame.isConnected).toBe(true)
    const saved = await call("vault.write", { path: DRAWING, text: "three" })
    expect(saved.error).toBeUndefined()
    expect(vault.files).toEqual({ "Jobs/Sketch.excalidraw": "three" })

    // Closing it still waits for its page to save.
    await say({ event: "drawing.flushable" })
    await user.click(
      screen.getByRole("button", { name: "Close Sketch.excalidraw" }),
    )
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({ event: "drawing.flush" }),
        "*",
      ),
    )
    expect(frame.isConnected).toBe(true)
  })
})

describe.each(["Plan.typ", "Plan.md", "plan.rs"])(
  "%s, open in a tab and written by a plugin's tool",
  (path) => {
    const WRITES: [string, (text: string) => [string, object]][] = [
      ["text", (text) => ["vault.write", { path, text }]],
      [
        "bytes",
        // A copy, as the encoder's may be of another realm here.
        (text) => [
          "vault.writeBytes",
          { path, bytes: new Uint8Array(encode(text)) },
        ],
      ],
    ]

    async function openBeside() {
      const vault = memoryVault({ [path]: "one\ntext\n" })
      const user = await start(vault)
      await openFromTree(user, path.endsWith(".rs") ? path : "Plan")
      const view = await editorWith("text")
      return { vault, view, tool: await page(/Board/, "the board's page") }
    }

    it.each(WRITES)("takes the %s, and keeps them", async (_kind, write) => {
      const { vault, view, tool } = await openBeside()

      await tool.call(...write("plugin's\ntext\n"))
      await waitFor(() => expect(textOf(view)).toBe("plugin's\ntext\n"))
      expect(view.dom.isConnected).toBe(true)

      act(() => typeAtEnd(view, "typed"))
      await waitFor(() =>
        expect(vault.files[path]).toBe("plugin's\ntext\ntyped"),
      )
    })

    it.each(WRITES)(
      "merges the %s with the edits not saved yet",
      async (_kind, write) => {
        const { vault, view, tool } = await openBeside()
        act(() => typeAtEnd(view, "typed"))
        await tool.call(...write("plugin's\ntext\n"))

        const both = "plugin's\ntext\ntyped"
        await waitFor(() => expect(textOf(view)).toBe(both))
        await waitFor(() => expect(vault.files[path]).toBe(both), {
          timeout: 3000,
        })
        expect(textOf(view)).toBe(both)
      },
    )

    it("keeps an edit saved while the plugin writes", async () => {
      const { vault, view, tool } = await openBeside()
      let land = nothing
      vault.before.writeFile = () =>
        new Promise<void>((resolve) => {
          vault.before.writeFile = undefined
          land = resolve
        })
      const written = tool.call("vault.write", {
        path,
        text: "plugin's\ntext\n",
      })
      act(() => typeAtEnd(view, "typed"))
      // Its save goes after the plugin's, and would put the old line back.
      await screen.findByText("Saving…")
      await act(async () => land())
      await written

      const both = "plugin's\ntext\ntyped"
      await waitFor(() => expect(textOf(view)).toBe(both))
      await waitFor(() => expect(vault.files[path]).toBe(both), {
        timeout: 3000,
      })
    })
  },
)

it("a note behind another tab has what a plugin wrote in it", async () => {
  const vault = memoryVault({ "Plan.typ": "text\n", "Other.typ": "other\n" })
  const user = await start(vault)
  await openFromTree(user, "Plan")
  await editorWith("text")
  await openFromTree(user, "Other")
  await editorWith("other")
  const tool = await page(/Board/, "the board's page")
  await tool.call("vault.write", { path: "Plan.typ", text: "newer text\n" })
  await user.click(screen.getByRole("tab", { name: "Plan" }))
  expect(textOf(await editorWith("text"))).toBe("newer text\n")
})

const shownPhoto = () =>
  screen.getByRole("img", { name: "photo.png" }).getAttribute("src")

it("an open picture is shown again when its file changes", async () => {
  let made = 0
  URL.createObjectURL = () => `blob:${++made}`
  URL.revokeObjectURL = () => {}
  const vault = memoryVault({ "photo.png": "one" })
  const user = await start(vault)
  await openFromTree(user, "photo.png")
  await waitFor(() => expect(shownPhoto()).toBe("blob:1"))

  await vault.changedOutside("photo.png", "two")
  await waitFor(() => expect(shownPhoto()).toBe("blob:2"))

  const tool = await page(/Board/, "the board's page")
  await tool.call("vault.write", { path: "photo.png", text: "three" })
  await waitFor(() => expect(shownPhoto()).toBe("blob:3"))
})

describe("switching vaults", () => {
  it("shows nothing the search found in the vault before", async () => {
    const vault = memoryVault({ "Plan.typ": "text\n" })
    vault.client.search = async () => [
      { path: "First.typ", matches: [{ line: 1, context: "text" }] },
    ]
    const user = await start(vault)
    const search = async () => {
      await user.click(screen.getByRole("tab", { name: "Search" }))
      await user.type(await screen.findByRole("searchbox"), "text")
    }
    await search()
    expect(await screen.findByText("First")).toBeTruthy()

    await user.click(screen.getByRole("tab", { name: "Files" }))
    await user.click(ribbon().getByRole("button", { name: "Switch vault" }))
    await user.click(
      await screen.findByRole("button", { name: "Open folder…" }),
    )
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    vault.client.search = () => new Promise(nothing)
    await search()
    expect(screen.queryByText("First")).toBeNull()
  })

  it("keeps the vault open when a drawing cannot be saved", async () => {
    const vault = memoryVault({ [DRAWING]: "one" })
    const user = await start(vault)
    const { say, post } = await openDrawing(user)
    await say({ event: "drawing.flushable" })

    await user.click(screen.getByRole("button", { name: "Switch vault" }))
    const requestId = await waitFor(() => {
      const flush = post.mock.calls
        .map(([message]) => message as { event?: string; requestId?: string })
        .find((message) => message.event === "drawing.flush")
      if (!flush) throw new Error("not asked yet")
      return flush.requestId
    })
    await say({ event: "drawing.flushed", requestId, error: "disk full" })

    expect(
      await screen.findByText(/could not be saved: disk full/),
    ).toBeTruthy()
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy()
    expect(screen.getByRole("tab", { name: "Sketch.excalidraw" })).toBeTruthy()
  })

  it.each(["Plan.typ", "Plan.md", "plan.rs"])(
    "keeps the vault open when %s cannot be saved",
    async (path) => {
      const vault = memoryVault({ [path]: "text\n" })
      const user = await start(vault)
      await openFromTree(user, path.endsWith(".rs") ? path : "Plan")
      const view = await editorWith("text")
      vault.failing.add(path)
      act(() => typeAtEnd(view, "typed"))

      await user.click(screen.getByRole("button", { name: "Switch vault" }))

      expect(
        await screen.findByText(/lan.* could not be saved: .*disk full/),
      ).toBeTruthy()
      expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy()
      expect(view.dom.isConnected).toBe(true)

      vault.failing.clear()
      await user.click(screen.getByRole("button", { name: "Switch vault" }))
      expect(
        await screen.findByRole("button", { name: "Open folder…" }),
      ).toBeTruthy()
      expect(vault.files[path]).toBe("text\ntyped")
    },
  )
})

const outsideHost = (name: string, disk: { text: string; full: boolean }) =>
  ({
    pick: async () => ({ id: "handle-1", name }),
    open: async () => {},
    read: async () => encode(disk.text),
    write: async (_id, contents) => {
      if (disk.full) throw new Error("disk full")
      disk.text =
        typeof contents === "string"
          ? contents
          : new TextDecoder().decode(contents)
    },
  }) satisfies SelectedFilesHost

const refused = () => screen.findByText(/lan.* could not be saved: /)

describe.each(["Plan.typ", "Plan.md", "plan.rs"])(
  "an edit of %s that cannot be saved",
  (path) => {
    const name = path.endsWith(".rs") ? path : "Plan"
    async function failedEdit() {
      const vault = memoryVault({
        [path]: "text\n",
        "Other.typ": "= Other\n",
        "Third.typ": "= Third\n",
      })
      const user = await start(vault)
      await openFromTree(user, "Other")
      await editorWith("= Other")
      await openFromTree(user, name)
      const view = await editorWith("text")
      vault.failing.add(path)
      act(() => typeAtEnd(view, "typed"))
      return { vault, user, view }
    }

    it.each<[string, (user: User) => Promise<void>, () => unknown]>([
      [
        "another tab is asked for",
        (user) => user.click(screen.getByRole("tab", { name: "Other" })),
        () => editorWith("= Other"),
      ],
      [
        "another file is opened",
        (user) => openFromTree(user, "Third"),
        () => editorWith("= Third"),
      ],
      [
        "its tab is closed",
        (user) =>
          user.click(screen.getByRole("button", { name: /^Close [Pp]lan/ })),
        () =>
          waitFor(() =>
            expect(screen.queryByRole("tab", { name: /^[Pp]lan/ })).toBeNull(),
          ),
      ],
    ])("stays on screen when %s", async (_, leave, done) => {
      const { vault, user, view } = await failedEdit()

      await leave(user)

      expect(await refused()).toBeTruthy()
      expect(view.dom.isConnected).toBe(true)
      expect(view.state.doc.toString()).toBe("text\ntyped")
      expect(vault.files[path]).toBe("text\n")

      vault.failing.clear()
      await leave(user)
      await done()
      expect(vault.files[path]).toBe("text\ntyped")
      expect(screen.queryByText(/could not be saved/)).toBeNull()
    })

    it("is not left out of a copy: none is made until it is saved", async () => {
      const { vault, user } = await failedEdit()
      const copy = path.replace(".", " 1.")
      const makeCopy = async () => {
        fireEvent.contextMenu(tree().getByRole("treeitem", { name }))
        await user.click(
          await screen.findByRole("menuitem", { name: "Make a copy" }),
        )
      }

      await makeCopy()
      expect(
        await tree().findByText(/lan.* could not be copied: .*disk full/),
      ).toBeTruthy()
      expect(vault.files).not.toHaveProperty([copy])

      vault.failing.clear()
      await makeCopy()
      await waitFor(() => expect(vault.files[copy]).toBe("text\ntyped"))
      await waitFor(() =>
        expect(tree().queryByText(/could not be copied/)).toBeNull(),
      )
    })

    it("stays when its save was still under way", async () => {
      const { vault, user, view } = await failedEdit()
      let land: (() => void) | undefined
      const wait = () =>
        new Promise<void>((resolve) => {
          land = resolve
        })
      vault.before.writeNote = wait
      vault.before.writeFile = wait
      await screen.findByText("Saving…")

      await user.click(screen.getByRole("button", { name: /^Close [Pp]lan/ }))
      vault.before.writeNote = undefined
      vault.before.writeFile = undefined
      await act(async () => land?.())

      expect(await refused()).toBeTruthy()
      expect(view.dom.isConnected).toBe(true)
    })

    it("can be discarded, and taken back", async () => {
      const { vault, user, view } = await failedEdit()
      await user.click(await screen.findByRole("button", { name: "Discard" }))
      expect(view.state.doc.toString()).toBe("text\n")
      expect(screen.queryByText(/disk full/)).toBeNull()

      vault.failing.clear()
      act(() => void undo(view))
      await waitFor(() => expect(vault.files[path]).toBe("text\ntyped"))

      vault.failing.add(path)
      act(() => typeAtEnd(view, "!"))
      await user.click(await screen.findByRole("button", { name: "Discard" }))
      await user.click(screen.getByRole("button", { name: /^Close [Pp]lan/ }))
      await waitFor(() => expect(view.dom.isConnected).toBe(false))
      expect(vault.files[path]).toBe("text\ntyped")
    })
  },
)

describe("an edit that cannot be saved", () => {
  it("does not come back once discarded in its next panel", async () => {
    const vault = memoryVault({
      "Plan.typ": "text\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Plan")
    const first = await editorWith("text")
    vault.failing.add("Plan.typ")
    act(() => typeAtEnd(first, "typed"))
    dragTab(screen.getByRole("tab", { name: "Plan" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    await waitFor(() => expect(first.dom.isConnected).toBe(false))
    await user.click(await screen.findByRole("button", { name: "Discard" }))
    const second = await editorWith("text")
    dragTab(screen.getByRole("tab", { name: "Plan" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "bottom",
    })
    await waitFor(() => expect(second.dom.isConnected).toBe(false))
    const third = await editorWith("text")
    expect(third.state.doc.toString()).toBe("text\n")
  })

  it("goes with a Typst note that moves while it is being saved", async () => {
    const vault = memoryVault({
      "Plan.typ": "text\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Plan")
    const first = await editorWith("text")
    vault.failing.add("Plan.typ")
    let land: (() => void) | undefined
    vault.before.writeNote = () =>
      new Promise<void>((resolve) => {
        land = resolve
      })
    act(() => typeAtEnd(first, "typed"))
    await screen.findByText("Saving…")
    dragTab(screen.getByRole("tab", { name: "Plan" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    await waitFor(() => expect(first.dom.isConnected).toBe(false))
    vault.before.writeNote = undefined
    await act(async () => land?.())
    const view = await editorWith("text")
    expect(view.state.doc.toString()).toBe("text\ntyped")
    vault.failing.clear()
    await waitFor(() => expect(vault.files["Plan.typ"]).toBe("text\ntyped"))
  })

  it("is not lost to a save that hangs", async () => {
    const vault = memoryVault({ "Plan.md": "text\n" })
    const user = await start(vault)
    await openFromTree(user, "Plan")
    const view = await editorWith("text")
    vault.before.writeFile = () => new Promise(() => {})
    act(() => typeAtEnd(view, "typed"))
    await user.click(screen.getByRole("button", { name: /^Close Plan/ }))
    expect(
      await screen.findByText(/^Plan.* is still being saved/, undefined, {
        timeout: 5000,
      }),
    ).toBeTruthy()
    expect(view.dom.isConnected).toBe(true)
  })

  it("is kept when typed while the next note is being read", async () => {
    const vault = memoryVault({
      "Plan.md": "text\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Plan")
    const view = await editorWith("text")
    vault.before.readNote = () => {
      vault.failing.add("Plan.md")
      act(() => typeAtEnd(view, "typed"))
    }
    await user.click(screen.getByRole("tab", { name: "Other" }))
    expect(await refused()).toBeTruthy()
    expect(view.dom.isConnected).toBe(true)
  })

  it("in a Markdown note keeps it in its panel", async () => {
    const vault = memoryVault({
      "Plan.md": "text\n",
      "Other.typ": "= Other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Plan")
    const view = await editorWith("text")
    vault.failing.add("Plan.md")
    act(() => typeAtEnd(view, "typed"))
    dragTab(screen.getByRole("tab", { name: /^Plan/ }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    expect(await screen.findByText(/Plan.* could not be saved/)).toBeTruthy()
    expect(view.dom.isConnected).toBe(true)
    // The keyboard stays in the text, too.
    act(() => view.focus())
    await user.click(view.contentDOM)
    expect(view.dom.contains(document.activeElement)).toBe(true)
  })

  it("leaves the other panels free", async () => {
    const vault = memoryVault({
      "Plan.md": "text\n",
      "Other.typ": "= Other\n",
      "Third.typ": "= Third\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Plan")
    const view = await editorWith("text")
    await openFromTree(user, "Other")
    dragTab(screen.getByRole("tab", { name: "Other" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    await screen.findByRole("region", { name: "Panel 2" })
    const plan = await editorWith("text")
    expect(view.dom.isConnected).toBe(false)
    vault.failing.add("Plan.md")
    act(() => typeAtEnd(plan, "typed"))
    await screen.findByText(/disk full/)
    await openFromTree(user, "Third")
    await editorWith("= Third")
    expect(plan.dom.isConnected).toBe(true)
  })

  it.each(["list.txt", "note.md", "note.typ"])(
    "keeps %s, from outside the vault, open",
    async (name) => {
      const disk = { text: "text\n", full: true }
      const user = await start(
        memoryVault({ "Ideas.typ": "= Ideas\n" }),
        outsideHost(name, disk),
      )
      await command(user, /Open file/)
      const view = await editorWith("text")
      act(() => typeAtEnd(view, "typed"))
      await openFromTree(user, "Ideas")
      expect(
        await screen.findByText(/(list|note).* could not be saved: /),
      ).toBeTruthy()
      expect(view.dom.isConnected).toBe(true)
      await user.click(screen.getByRole("button", { name: "Discard" }))
      expect(view.state.doc.toString()).toBe("text\n")
      act(() => void undo(view))
      disk.full = false
      await openFromTree(user, "Ideas")
      await editorWith("= Ideas")
      expect(disk.text).toBe("text\ntyped")
    },
  )
})

describe("a file opened from outside the vault", () => {
  it.each(["list.txt", "note.md", "note.typ"])(
    "is not opened as text when it is not UTF-8: %s",
    async (name) => {
      const write = vi.fn<SelectedFilesHost["write"]>(async () => {})
      const user = await start(memoryVault({ "Ideas.typ": "= Ideas\n" }), {
        pick: async () => ({ id: "handle-1", name }),
        open: async () => {},
        // "ação" in Latin-1.
        read: async () => new Uint8Array([0x61, 0xe7, 0xe3, 0x6f]),
        write,
      })
      await command(user, /Open file/)
      expect(
        await screen.findByText(
          `${name} is not UTF-8 text, so it can't be edited here.`,
        ),
      ).toBeTruthy()
      expect(document.querySelector(".cm-editor")).toBeNull()
      expect(write).not.toHaveBeenCalled()
    },
  )
})

/** Opens the drawing `name` and speaks for its page, which saves on request. */
async function drawingPage(user: User, name: string, title?: RegExp) {
  await openFromTree(user, name.replace(".excalidraw", ""))
  return savingPage(await page(title))
}

/** Speaks for the page of the tool Board, which saves on request. */
const toolPage = async () =>
  savingPage(await page(/^Board$/, "the board's page"))

async function savingPage(drawing: Awaited<ReturnType<typeof page>>) {
  await drawing.say({ event: "drawing.flushable" })
  const requests = () =>
    drawing.post.mock.calls
      .map(([message]) => message as { event?: string; requestId?: string })
      .filter(({ event }) => event === "drawing.flush")
  let answered = 0
  /** Answers the next request to save, once there is one. */
  const answer = async (error?: string) => {
    await waitFor(() => expect(requests().length).toBeGreaterThan(answered))
    const { requestId } = requests()[answered++]
    await drawing.say({ event: "drawing.flushed", requestId, error })
  }
  return { ...drawing, answer, requests }
}

const closeTab = (user: User, name: string) =>
  user.click(screen.getByRole("button", { name: `Close ${name}` }))

const SKETCH = "Sketch.excalidraw"
const NOT_SAVED = `${SKETCH} could not be saved: disk full`

describe("a drawing that could not be saved", () => {
  it("can be tried again, and its notice goes once it is saved", async () => {
    const user = await start(memoryVault({ [SKETCH]: "one" }))
    const { answer, frame } = await drawingPage(user, SKETCH)
    await closeTab(user, SKETCH)
    await answer("disk full")
    expect(await screen.findByText(NOT_SAVED)).toBeTruthy()

    await user.click(screen.getByRole("button", { name: "Try again" }))
    await answer()
    await waitFor(() => expect(screen.queryByText(/disk full/)).toBeNull())
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull()
    expect(frame.isConnected).toBe(true)
  })

  it("can be closed once its edits are discarded", async () => {
    const user = await start(memoryVault({ [SKETCH]: "one" }))
    const { answer } = await drawingPage(user, SKETCH)
    await closeTab(user, SKETCH)
    await answer("disk full")
    await screen.findByText(NOT_SAVED)
    await user.click(screen.getByRole("button", { name: "Discard" }))
    await waitFor(() => expect(screen.queryByText(/disk full/)).toBeNull())
    await closeTab(user, SKETCH)
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: SKETCH })).toBeNull(),
    )
  })

  it("is still told of after another panel's tab saves and closes", async () => {
    const vault = memoryVault({
      [SKETCH]: "one",
      "Plan.md": "text\n",
      "Other.md": "other\n",
    })
    const user = await start(vault)
    await openFromTree(user, "Plan")
    await openFromTree(user, "Other")
    dragTab(screen.getByRole("tab", { name: "Other.md" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    const { answer } = await drawingPage(user, SKETCH)
    await closeTab(user, SKETCH)
    await answer("disk full")
    await screen.findByText(NOT_SAVED)

    const plan = await editorWith("text")
    act(() => typeAtEnd(plan, "typed"))
    await closeTab(user, "Plan.md")
    await waitFor(() => expect(plan.dom.isConnected).toBe(false))
    expect(vault.files["Plan.md"]).toBe("text\ntyped")
    expect(screen.getByText(NOT_SAVED)).toBeTruthy()
  })
})

async function turnOff(user: User, plugin: RegExp) {
  await command(user, /Workspace settings/)
  const dialog = within(
    await screen.findByRole("dialog", { name: "Workspace settings" }),
  )
  await user.click(await dialog.findByRole("tab", { name: "Plugins" }))
  await user.click(await dialog.findByRole("switch", { name: plugin }))
  await user.keyboard("{Escape}")
}

describe("a plugin turned off", () => {
  it("saves its tabs also when the vault stops allowing it", async () => {
    const user = await start(memoryVault({ "Plan.board": "one" }))
    const { answer, frame } = await drawingPage(user, "Plan.board", /Boards/)
    await turnOff(user, /third-party/)
    expect(frame.isConnected).toBe(true)
    await answer()
    await waitFor(() => expect(frame.isConnected).toBe(false))
  })

  it("keeps only the tab that cannot be saved, and says so", async () => {
    const user = await start(
      memoryVault({ [SKETCH]: "one", "Behind.excalidraw": "two" }),
    )
    await openFromTree(user, "Behind")
    const behind = await screen.findByTitle(/Excalidraw/)
    await openFromTree(user, "Sketch")
    await waitFor(() => expect(behind.isConnected).toBe(false))
    const { answer, frame } = await drawingPage(user, SKETCH)

    await turnOff(user, /Excalidraw/)
    await answer("disk full")

    await waitFor(() =>
      expect(
        screen.queryByRole("tab", { name: "Behind.excalidraw" }),
      ).toBeNull(),
    )
    expect(frame.isConnected).toBe(true)
    expect(screen.getByRole("tab", { name: SKETCH })).toBeTruthy()
    expect(
      screen.getByText(/disk full\. Its plugin was turned off: the tab closes/),
    ).toBeTruthy()

    // Once it is saved, nothing has it stay.
    await user.click(screen.getByRole("button", { name: "Try again" }))
    await answer()
    // It is asked again as it closes.
    await answer()
    await waitFor(() => expect(frame.isConnected).toBe(false))
    expect(screen.queryByRole("tab", { name: SKETCH })).toBeNull()
    expect(screen.queryByText(/disk full/)).toBeNull()
  })

  it("closes a tab that cannot be saved once its edits are discarded", async () => {
    const user = await start(memoryVault({ "Plan.board": "one" }))
    const { answer } = await drawingPage(user, "Plan.board", /Boards/)
    await turnOff(user, /third-party/)
    await answer("disk full")
    await user.click(await screen.findByRole("button", { name: "Discard" }))
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Plan.board" })).toBeNull(),
    )
    expect(screen.queryByTitle(/Boards/)).toBeNull()
  })

  it("has its tool save first, which then goes", async () => {
    const vault = memoryVault({ "Plan.md": "text\n" })
    const user = await start(vault)
    const { answer, call, frame } = await toolPage()
    await turnOff(user, /^Board$/)
    expect(frame.isConnected).toBe(true)
    expect(screen.getByRole("tab", { name: "Board" })).toBeTruthy()
    await call("vault.write", { path: "Plan.md", text: "from the tool" })
    expect(vault.files["Plan.md"]).toBe("from the tool")
    await answer()
    await waitFor(() => expect(frame.isConnected).toBe(false))
    expect(screen.queryByRole("tab", { name: "Board" })).toBeNull()
  })

  it("keeps a tool that cannot save, until it is saved", async () => {
    const user = await start(memoryVault({}))
    const { answer, frame } = await toolPage()
    await turnOff(user, /^Board$/)
    await answer("disk full")
    expect(
      await screen.findByText(
        /^Board could not be saved: disk full\. Its plugin was turned off/,
      ),
    ).toBeTruthy()
    expect(frame.isConnected).toBe(true)
    // Another plugin turned off leaves it alone.
    await turnOff(user, /Excalidraw/)
    await answer("disk full")
    expect(frame.isConnected).toBe(true)

    await user.click(screen.getByRole("button", { name: "Try again" }))
    await answer()
    await answer()
    await waitFor(() => expect(frame.isConnected).toBe(false))
    expect(screen.queryByRole("tab", { name: "Board" })).toBeNull()
    expect(screen.queryByText(/disk full/)).toBeNull()
  })

  it("closes a tool that cannot be saved once its edits are discarded", async () => {
    const user = await start(memoryVault({}))
    const { answer } = await toolPage()
    await turnOff(user, /^Board$/)
    await answer("disk full")
    await user.click(await screen.findByRole("button", { name: "Discard" }))
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Board" })).toBeNull(),
    )
  })

  it("keeps its tool when it is on again as that closes", async () => {
    const user = await start(memoryVault({}))
    const { answer, frame, requests } = await toolPage()
    await turnOff(user, /^Board$/)
    // Asked as the setting changes, and as it has been saved.
    await answer("disk full")
    await answer("disk full")
    await user.click(await screen.findByRole("button", { name: "Try again" }))
    await answer()
    // Saved, it is asked again as it closes.
    await waitFor(() => expect(requests()).toHaveLength(4))
    await turnOff(user, /^Board$/)
    await answer()
    await act(async () => {})
    expect(frame.isConnected).toBe(true)
    expect(screen.getByRole("tab", { name: "Board" })).toBeTruthy()
  })

  it("does not give its tool's tab to another plugin that is off", async () => {
    const twin = { ...board, id: "twin", name: "Twin" }
    const user = await start(memoryVault({}), undefined, undefined, [
      twin,
      board,
    ])
    const { answer, frame } = await toolPage()
    await turnOff(user, /^Board$/)
    expect(frame.isConnected).toBe(true)
    expect(screen.queryByTitle("Twin")).toBeNull()
    await answer()
    await waitFor(() => expect(frame.isConnected).toBe(false))
    expect(screen.queryByTitle("Twin")).toBeNull()
  })

  it("keeps its tool when it is on again before that has saved", async () => {
    const user = await start(memoryVault({}))
    const { answer, frame } = await toolPage()
    await turnOff(user, /^Board$/)
    await turnOff(user, /^Board$/)
    await answer()
    await act(async () => {})
    expect(frame.isConnected).toBe(true)
    expect(screen.getByRole("tab", { name: "Board" })).toBeTruthy()
  })
})

const drawingAndNote = () => ({ [DRAWING]: "one", "Jobs/Plan.md": "text\n" })

describe("while a drawing is still being saved", () => {
  it("other files can be renamed and deleted", async () => {
    const vault = memoryVault(drawingAndNote())
    const user = await start(vault)
    const { requests } = await drawingPage(user, SKETCH)
    await rename(user, "Plan", "Ideas")
    await waitFor(() =>
      expect(vault.files).toEqual({
        [DRAWING]: "one",
        "Jobs/Ideas.md": "text\n",
      }),
    )
    await user.click(tree().getByRole("button", { name: "Delete Ideas" }))
    await waitFor(() => expect(vault.files).toEqual({ [DRAWING]: "one" }))
    expect(requests()).toEqual([])
  })

  it("its own folder waits for it, and is renamed once it is saved", async () => {
    const vault = memoryVault(drawingAndNote())
    const user = await start(vault)
    const { answer, call } = await drawingPage(user, SKETCH)
    await rename(user, "Work", "Art")
    await call("vault.write", { path: DRAWING, text: "two" })
    expect(vault.files[DRAWING]).toBe("two")
    await answer()
    await waitFor(() =>
      expect(vault.files["Art/Sketch.excalidraw"]).toBe("two"),
    )
    expect(vault.files[DRAWING]).toBeUndefined()
  })

  it("its own folder stays when it cannot be saved", async () => {
    const vault = memoryVault(drawingAndNote())
    const user = await start(vault)
    const { answer } = await drawingPage(user, SKETCH)
    await rename(user, "Work", "Art")
    await answer("disk full")
    expect(await screen.findByText(/Sketch.*disk full/)).toBeTruthy()
    expect(vault.files[DRAWING]).toBe("one")
  })
})

function shellWindow() {
  let asked: (() => void) | undefined
  const host = {
    frame: "hidden",
    nextFrame: "hidden",
    zoom: 1,
    setZoom: async () => {},
    chooseFrame: async () => {},
    restart: vi.fn<WindowHost["restart"]>(async () => {}),
    minimize: async () => {},
    toggleMaximize: async () => {},
    close: vi.fn<WindowHost["close"]>(async () => {}),
    watchMaximized: () => () => {},
    watchClose(onAsk) {
      asked = onAsk
      return () => {}
    },
  } satisfies WindowHost
  /** The desktop asks the window to close, as Alt+F4 does. */
  const askToClose = () => act(async () => asked?.())
  return { host, askToClose }
}

const dialog = () =>
  screen.findByRole(
    "dialog",
    { name: "Close without saving?" },
    {
      timeout: FRAME_FLUSH_TIMEOUT_MS + 2000,
    },
  )
const closeWindow = (user: User) =>
  user.click(screen.getByRole("button", { name: "Close" }))

describe("closing the window", () => {
  it("waits for a drawing, and closes once it is saved", async () => {
    const { host } = shellWindow()
    const user = await start(memoryVault({ [SKETCH]: "one" }), undefined, host)
    const { answer } = await drawingPage(user, SKETCH)
    await closeWindow(user)
    expect(host.close).not.toHaveBeenCalled()
    await answer()
    await waitFor(() => expect(host.close).toHaveBeenCalledOnce())
  })

  it("saves what is edited while another tab is being saved", async () => {
    const vault = memoryVault({ [SKETCH]: "one", "Plan.md": "text\n" })
    const { host } = shellWindow()
    const user = await start(vault, undefined, host)
    await openFromTree(user, "Sketch")
    await openFromTree(user, "Plan")
    dragTab(screen.getByRole("tab", { name: "Plan.md" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    await screen.findByRole("region", { name: "Panel 2" })
    const drawing = await page()
    await drawing.say({ event: "drawing.flushable" })
    const view = await editorWith("text")
    await closeWindow(user)
    const { requestId } = await waitFor(() => {
      const request = drawing.post.mock.calls
        .map(([message]) => message as { event?: string; requestId?: string })
        .find(({ event }) => event === "drawing.flush")
      if (!request) throw new Error("not asked yet")
      return request
    })
    act(() => typeAtEnd(view, "typed"))
    await drawing.say({ event: "drawing.flushed", requestId })
    // The drawing is asked again too, and has nothing more.
    await waitFor(() => expect(vault.files["Plan.md"]).toBe("text\ntyped"))
    expect(host.close).not.toHaveBeenCalled()
  })

  it("asks first when a drawing is still being saved", async () => {
    const { host } = shellWindow()
    const user = await start(memoryVault({ [SKETCH]: "one" }), undefined, host)
    const { frame } = await drawingPage(user, SKETCH)
    await closeWindow(user)
    const asking = within(await dialog())
    expect(asking.getByText(`${SKETCH} is still being saved.`)).toBeTruthy()
    expect(host.close).not.toHaveBeenCalled()

    await user.click(asking.getByRole("button", { name: "Keep open" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(host.close).not.toHaveBeenCalled()
    expect(frame.isConnected).toBe(true)
  })

  it.each(["Plan.typ", "Plan.md"])(
    "asks first when %s cannot be saved, however it is closed",
    async (path) => {
      const vault = memoryVault({ [path]: "text\n" })
      const { host, askToClose } = shellWindow()
      const user = await start(vault, undefined, host)
      await openFromTree(user, "Plan")
      const view = await editorWith("text")
      vault.failing.add(path)
      act(() => typeAtEnd(view, "typed"))
      await askToClose()
      const asking = within(await dialog())
      expect(asking.getByText(/^Plan.* could not be saved: /)).toBeTruthy()
      expect(host.close).not.toHaveBeenCalled()
      await user.click(asking.getByRole("button", { name: "Close anyway" }))
      await waitFor(() => expect(host.close).toHaveBeenCalledOnce())
    },
  )

  it("does not wait for ever for a text whose save hangs", async () => {
    const vault = memoryVault({ "Plan.md": "text\n" })
    const { host } = shellWindow()
    const user = await start(vault, undefined, host)
    await openFromTree(user, "Plan")
    const view = await editorWith("text")
    vault.before.writeFile = () => new Promise(() => {})
    act(() => typeAtEnd(view, "typed"))
    await closeWindow(user)
    expect(
      within(await dialog()).getByText("Plan.md is still being saved."),
    ).toBeTruthy()
  })
})

const leavePage = () => {
  const event = new Event("beforeunload", { cancelable: true })
  act(() => void window.dispatchEvent(event))
  return event.defaultPrevented
}

describe("leaving the page", () => {
  it("asks first while a text is not saved yet, and saves it", async () => {
    const vault = memoryVault({ "Plan.md": "text\n" })
    const user = await start(vault)
    await openFromTree(user, "Plan")
    const view = await editorWith("text")
    expect(leavePage()).toBe(false)
    act(() => typeAtEnd(view, "typed"))
    expect(leavePage()).toBe(true)
    await waitFor(() => expect(vault.files["Plan.md"]).toBe("text\ntyped"))
    await waitFor(() => expect(leavePage()).toBe(false))
  })

  it("asks first while a drawing has something to save", async () => {
    const user = await start(memoryVault({ [SKETCH]: "one" }))
    const { say, answer } = await drawingPage(user, SKETCH)
    expect(leavePage()).toBe(false)
    await say({ event: "drawing.saves", unsaved: true })
    expect(leavePage()).toBe(true)
    // It is asked to save at once, in case the user stays.
    await answer()
    expect(leavePage()).toBe(true)
    await answer()
    await say({ event: "drawing.saves", unsaved: false })
    expect(leavePage()).toBe(false)
  })

  it("saves at once when the app goes to the background", async () => {
    const vault = memoryVault({ "Plan.md": "text\n" })
    const user = await start(vault)
    await openFromTree(user, "Plan")
    const view = await editorWith("text")
    const write = vi.spyOn(vault.client, "writeFile")
    act(() => typeAtEnd(view, "typed"))
    expect(write).not.toHaveBeenCalled()
    const hidden = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden")
    act(() => void document.dispatchEvent(new Event("visibilitychange")))
    hidden.mockRestore()
    expect(write).toHaveBeenCalledWith("Plan.md", "text\ntyped")
  })
})

const LINES = "one\n\ntwo\n\nthree\n"

async function openHomeOnServer(files: Record<string, string>) {
  const vault = memoryVault(files)
  const user = await start(vault)
  await vault.connection(true)
  await openFromTree(user, "Home")
  const view = await editorWith("two")
  return { vault, user, view }
}

const failedSave = () => screen.findByText(/Could not save/)

describe("a server that was away", () => {
  describe.each(["Home.typ", "Home.md"])("with %s open", (path) => {
    it("shows what changed meanwhile, and no edit undoes it", async () => {
      const { vault, view } = await openHomeOnServer({ [path]: LINES })
      await vault.connection(false)
      vault.files[path] = "ONE\n\ntwo\n\nthree\n"
      await vault.connection(true)

      await editorWith("ONE")
      typeAtEnd(view, "four")
      await waitFor(() =>
        expect(vault.files[path]).toBe("ONE\n\ntwo\n\nthree\nfour"),
      )
    })

    it("gets the edits made meanwhile, merged into what changed there", async () => {
      const { vault, view } = await openHomeOnServer({ [path]: LINES })
      await vault.connection(false)
      typeAtEnd(view, "four")
      expect((await failedSave()).textContent).toContain("unreachable")
      vault.files[path] = "ONE\n\ntwo\n\nthree\n"

      await vault.connection(true)

      // Without another word from the user.
      await waitFor(() =>
        expect(vault.files[path]).toBe("ONE\n\ntwo\n\nthree\nfour"),
      )
      expect(view.state.doc.toString()).toBe(vault.files[path])
      await waitFor(() => expect(screen.queryByText(/Could not/)).toBeNull())
    })

    it("does not get twice what a save without an answer did write", async () => {
      const { vault, view } = await openHomeOnServer({ [path]: LINES })
      const call = path.endsWith(".md") ? "writeFile" : "writeNote"
      vault.before[call] = () => {
        vault.files[path] = `${LINES}four five`
        throw new ClientError("Unreachable", "no answer")
      }
      typeAtEnd(view, "four five")
      await failedSave()
      vault.before[call] = undefined
      await vault.connection(false)
      typeAtEnd(view, " six")

      await vault.connection(true)

      await waitFor(() =>
        expect(vault.files[path]).toBe(`${LINES}four five six`),
      )
    })

    it("closes a note that went meanwhile, unless it has edits", async () => {
      const { vault, user } = await openHomeOnServer({
        [path]: LINES,
        "Other.md": "Other two\n",
      })
      await vault.connection(false)
      delete vault.files[path]
      await vault.connection(true)
      await waitFor(() =>
        expect(screen.queryByRole("tab", { name: /^Home/ })).toBeNull(),
      )

      await openFromTree(user, "Other")
      const other = await editorWith("Other two")
      await vault.connection(false)
      typeAtEnd(other, "kept")
      delete vault.files["Other.md"]
      await vault.connection(true)
      await failedSave()
      expect(other.state.doc.toString()).toContain("kept")
      expect(screen.getByRole("tab", { name: /^Other/ })).toBeTruthy()
    })
  })

  it("gives a save without an answer to the file's other tab too", async () => {
    const vault = memoryVault({ "Plan.typ": "text\n" })
    const user = await start(vault)
    await vault.connection(true)
    const { note, source } = await openBoth(user)
    vault.before.writeNote = () => {
      vault.files["Plan.typ"] = "text\nfour"
      throw new ClientError("Unreachable", "no answer")
    }
    act(() => typeAtEnd(note, "four"))
    await failedSave()
    vault.before.writeNote = undefined
    await vault.connection(false)

    await vault.connection(true)
    await waitFor(() => expect(textOf(source)).toBe("text\nfour"))
    act(() => typeAtEnd(source, " five"))
    await waitFor(() => expect(vault.files["Plan.typ"]).toBe("text\nfour five"))
    expect(textOf(note)).toBe("text\nfour five")
  })

  it("is asked again when the vault could not be read, and saves then", async () => {
    const { vault, view } = await openHomeOnServer({ "Home.typ": LINES })
    await vault.connection(false)
    typeAtEnd(view, "four")
    await failedSave()
    vault.files["New.typ"] = "New\n"
    vault.before.tree = () => {
      throw new Error("not now")
    }
    await vault.connection(true)
    expect(await screen.findByText(/could not be read again/)).toBeTruthy()
    vault.before.tree = undefined
    await waitFor(() => expect(vault.files["Home.typ"]).toBe(`${LINES}four`), {
      timeout: 10_000,
    })
  })

  it("keeps its file when that cannot be read again", async () => {
    const { vault, view } = await openHomeOnServer({ "Home.typ": LINES })
    await vault.connection(false)
    typeAtEnd(view, "four")
    await failedSave()
    vault.files["Home.typ"] = "theirs two\n"
    let unreadable = true
    vault.before.readNote = () => {
      if (unreadable) throw new Error("not now")
    }
    await vault.connection(true)
    expect(
      await screen.findByText(/Could not save.*could not be read again/),
    ).toBeTruthy()
    expect(vault.files["Home.typ"]).toBe("theirs two\n")

    unreadable = false
    await waitFor(
      () => expect(vault.files["Home.typ"]).toMatch(/theirs[^]*four/),
      { timeout: 10_000 },
    )
  })

  it("has its tree and a note behind another tab read again", async () => {
    const { vault, user } = await openHomeOnServer({
      "Home.typ": LINES,
      "Other.typ": "Other\n",
    })
    await openFromTree(user, "Other")
    await editorWith("Other")
    await vault.connection(false)
    vault.files["Home.typ"] = `ONE${LINES}`
    vault.files["New.typ"] = "New\n"
    await vault.connection(true)

    expect(await tree().findByRole("button", { name: "New" })).toBeTruthy()
    await user.click(screen.getByRole("tab", { name: "Home" }))
    await editorWith("ONE")
  })

  it("is told of only once it lasts", async () => {
    const { vault } = await openHomeOnServer({ "Home.typ": LINES })
    const sign = { name: /^The server is unreachable/ }
    expect(screen.queryByRole("status", sign)).toBeNull()
    await vault.connection(false)
    expect(screen.queryByRole("status", sign)).toBeNull()
    expect(
      await screen.findByRole("status", sign, { timeout: 5000 }),
    ).toBeTruthy()
    await vault.connection(true)
    expect(screen.queryByRole("status", sign)).toBeNull()
  })

  it("is not listened to once its vault is closed", async () => {
    const { vault, user } = await openHomeOnServer({ "Home.typ": LINES })
    expect(vault.watched()).toBe(true)
    await user.click(screen.getByRole("button", { name: "Switch vault" }))
    await screen.findByRole("button", { name: "Open folder…" })
    expect(vault.watched()).toBe(false)
  })
})

it("takes no shortcuts while it is out of use, behind the sign-in screen", async () => {
  const vault = memoryVault({ "Home.typ": "= Home\n" })
  render(
    <div inert>
      <App
        client={vault.client}
        engine={engine}
        pickVault={async () => undefined}
      />
    </div>,
  )
  fireEvent.keyDown(window, { key: "p", ctrlKey: true })
  await act(async () => {})
  expect(screen.queryByRole("dialog")).toBeNull()
})

const main = () => within(screen.getByRole("main"))

/** Opens a file with a plain click in the tree. */
const readFile = async (user: User, name: string) =>
  user.click(await tree().findByRole("button", { name }))
/** The names of the main zone's tabs, the temporary ones as `(name)`. */
const mainTabs = () =>
  main()
    .getAllByRole("tab")
    .map((tab) => {
      const id = tab.getAttribute("aria-describedby")
      const said = id && document.getElementById(id)?.textContent
      return said === "Temporary tab" ? `(${tab.textContent})` : tab.textContent
    })

describe("a temporary tab", () => {
  const FILES = {
    "Home.typ": "home",
    "Ideas.typ": "ideas",
    "Plan.md": "plan",
    "Work.typ": "work",
  }

  it.each([
    ["Home", "Home", "home"],
    ["Plan", "Plan.md", "plan"],
  ])(
    "with %s is kept by an edit, also once undone",
    async (name, title, text) => {
      const user = await start(memoryVault({ ...FILES }))
      await readFile(user, "Ideas")
      await readFile(user, name)
      await waitFor(() => expect(mainTabs()).toEqual([`(${title})`]))

      const view = await editorWith(text)
      act(() => typeAtEnd(view, "typed"))
      act(() => void undo(view))
      await waitFor(() => expect(mainTabs()).toEqual([title]))
      await readFile(user, "Work")
      await waitFor(() => expect(mainTabs()).toEqual([title, "(Work)"]))
    },
  )

  it("with a plugin's page is kept once the page has edits, or saves", async () => {
    const vault = memoryVault({
      ...FILES,
      "Plan.board": "one",
      [DRAWING]: "one",
    })
    const user = await start(vault)
    await readFile(user, "Ideas")
    await readFile(user, "Sketch")
    const { say } = await page()
    await waitFor(() => expect(mainTabs()).toEqual(["(Sketch.excalidraw)"]))
    await say({ event: "drawing.saves", unsaved: false })
    await say({ event: "drawing.saves", unsaved: true, edited: false })
    await waitFor(() => expect(mainTabs()).toEqual(["(Sketch.excalidraw)"]))
    await say({ event: "drawing.saves", unsaved: true })
    await waitFor(() => expect(mainTabs()).toEqual(["Sketch.excalidraw"]))
    await say({ event: "drawing.saves", unsaved: false })
    await waitFor(() => expect(mainTabs()).toEqual(["Sketch.excalidraw"]))
  })

  it("that is asked to save as another file takes its place stays if it has edits", async () => {
    const vault = memoryVault({ ...FILES, [DRAWING]: "one" })
    const user = await start(vault)
    await readFile(user, "Sketch")
    const { say, call, post } = await page()
    await say({ event: "drawing.flushable" })
    await readFile(user, "Ideas")
    const asked = await waitFor(() => {
      const request = post.mock.calls
        .map(([message]) => message as { event?: string; requestId?: string })
        .find((message) => message.event === "drawing.flush")
      if (!request) throw new Error("not asked yet")
      return request
    })
    await call("vault.write", { path: DRAWING, text: "two" })
    await say({ event: "drawing.flushed", requestId: asked.requestId })

    await waitFor(() =>
      expect(mainTabs()).toEqual(["Sketch.excalidraw", "(Ideas)"]),
    )
    expect(vault.files[DRAWING]).toBe("two")
  })

  it("shows the file asked for last, however long the one before takes", async () => {
    const vault = memoryVault({ ...FILES })
    const user = await start(vault)
    await readFile(user, "Home")
    let release: (() => void) | undefined
    vault.before.readNote = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    await readFile(user, "Ideas")
    vault.before.readNote = undefined
    await readFile(user, "Plan")
    await waitFor(() => expect(mainTabs()).toEqual(["(Plan.md)"]))
    await act(async () => release?.())
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(mainTabs()).toEqual(["(Plan.md)"])
  })

  it("is not taken by a file asked for before the user went to it", async () => {
    const vault = memoryVault({ ...FILES })
    const user = await start(vault)
    await openFromTree(user, "Home")
    await readFile(user, "Plan")
    await waitFor(() => expect(mainTabs()).toEqual(["Home", "(Plan.md)"]))
    await user.click(main().getByRole("tab", { name: "Home" }))
    let release: (() => void) | undefined
    vault.before.readNote = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    await readFile(user, "Ideas")
    vault.before.readNote = undefined
    await user.click(main().getByRole("tab", { name: "Plan.md" }))
    await act(async () => release?.())
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(mainTabs()).toEqual(["Home", "(Plan.md)"])
  })

  it("is not taken by an earlier file that waited for an edit to be saved", async () => {
    const vault = memoryVault({ ...FILES })
    const user = await start(vault)
    await readFile(user, "Home")
    const view = await editorWith("home")
    let release: (() => void) | undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    vault.before.writeNote = () => held
    act(() => typeAtEnd(view, "typed"))
    await user.keyboard("{Control>}o{/Control}")
    const quickOpen = within(
      await screen.findByRole("dialog", { name: "Quick open" }),
    )
    await user.click(await quickOpen.findByRole("button", { name: /Ideas/ }))
    await readFile(user, "Plan")
    await act(async () => release?.())
    await waitFor(() => expect(mainTabs()).toEqual(["Home", "(Plan.md)"]))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(mainTabs()).toEqual(["Home", "(Plan.md)"])
  })

  it("is reused by Back and Forward", async () => {
    const user = await start(memoryVault({ ...FILES }))
    for (const [name, title] of [
      ["Home", "Home"],
      ["Plan", "Plan.md"],
      ["Work", "Work"],
    ]) {
      await readFile(user, name)
      await waitFor(() => expect(mainTabs()).toEqual([`(${title})`]))
    }
    await command(user, /^Back/)
    await waitFor(() => expect(mainTabs()).toEqual(["(Plan.md)"]))
    await command(user, /^Back/)
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
    await command(user, /^Forward/)
    await waitFor(() => expect(mainTabs()).toEqual(["(Plan.md)"]))
  })

  it("is reached by Back past a file whose plugin was turned off", async () => {
    const vault = memoryVault({ ...FILES })
    const user = await start(vault)
    for (const name of ["Home", "Plan", "Work"]) {
      await readFile(user, name)
      await waitFor(() => expect(mainTabs()).toHaveLength(1))
    }
    await turnOff(user, /Markdown/)
    await command(user, /^Back/)
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
    await command(user, /^Forward/)
    await waitFor(() => expect(mainTabs()).toEqual(["(Work)"]))
  })

  it("goes back one file for two quick asks while the file is read", async () => {
    const vault = memoryVault({ ...FILES })
    const user = await start(vault)
    for (const name of ["Home", "Ideas", "Work"]) {
      await readFile(user, name)
      await waitFor(() => expect(mainTabs()).toEqual([`(${name})`]))
    }
    const releases: (() => void)[] = []
    vault.before.readNote = () =>
      new Promise<void>((resolve) => releases.push(resolve))
    await user.click(main().getByRole("button", { name: "Back" }))
    await user.click(main().getByRole("button", { name: "Back" }))
    vault.before.readNote = undefined
    await waitFor(() => {
      for (const release of releases) release()
      expect(mainTabs()).toEqual(["(Ideas)"])
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    await command(user, /^Back/)
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
  })

  it("opens although a tool was picked while it is read", async () => {
    const vault = memoryVault({ ...FILES })
    const user = await start(vault)
    let release: (() => void) | undefined
    vault.before.readNote = () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
    await readFile(user, "Ideas")
    await user.click(screen.getByRole("tab", { name: "Backlinks" }))
    await act(async () => release?.())
    await waitFor(() => expect(mainTabs()).toEqual(["(Ideas)"]))
  })

  it("stays beside its note's source", async () => {
    const user = await start(memoryVault({ ...FILES }))
    await readFile(user, "Home")
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
    await command(user, /as source/)
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)", "Home.typ"]))
  })

  it("is kept by Keep open in its menu, which goes with it", async () => {
    const user = await start(memoryVault({ ...FILES }))
    await readFile(user, "Home")
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
    const tab = main().getByRole("tab", { name: "Home" })
    act(() => tab.focus())
    await user.keyboard("{Shift>}{F10}{/Shift}")
    await user.click(await screen.findByRole("menuitem", { name: "Keep open" }))
    await waitFor(() => expect(mainTabs()).toEqual(["Home"]))
    fireEvent.contextMenu(tab)
    await screen.findByRole("menuitem", { name: "Close" })
    expect(screen.queryByRole("menuitem", { name: "Keep open" })).toBeNull()
  })

  it("has its menu for a finger that holds it without moving", async () => {
    const user = await start(memoryVault({ ...FILES }))
    await readFile(user, "Home")
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
    const tab = main().getByRole("tab", { name: "Home" })
    const finger = {
      pointerId: 1,
      isPrimary: true,
      pointerType: "touch",
      clientX: 500,
      clientY: 10,
      button: 0,
    }
    fireEvent.pointerDown(tab, { ...finger, buttons: 1 })
    await act(() => new Promise((resolve) => setTimeout(resolve, 350)))
    act(() => void fireEvent.pointerUp(tab, finger))
    await user.click(await screen.findByRole("menuitem", { name: "Keep open" }))
    await waitFor(() => expect(mainTabs()).toEqual(["Home"]))
  })

  it("leaves the keyboard focus on the tab that takes its place", async () => {
    const vault = memoryVault({ ...FILES })
    const user = await start(vault)
    await readFile(user, "Home")
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
    await readFile(user, "Ideas")
    await waitFor(() => expect(mainTabs()).toEqual(["(Ideas)"]))
    act(() => main().getByRole("tab", { name: "Ideas" }).focus())
    // With the mouse's own button, which moves no focus.
    act(() => main().getByRole("button", { name: "Back" }).click())
    await waitFor(() => expect(mainTabs()).toEqual(["(Home)"]))
    expect(document.activeElement).toBe(
      main().getByRole("tab", { name: "Home" }),
    )
  })
})

const statusField = () =>
  main().findByRole<HTMLInputElement>("combobox", { name: "status" })

describe("a property edited in the panel", () => {
  const NOTE = "---\nstatus: draft\n---\ntext"
  const EDITED = "---\nstatus: draft2\n---\ntext"
  /** Opens `name`, and edits its status; `answer` ends the write. */
  async function startEditing(path: string) {
    const vault = memoryVault({ [path]: NOTE, "list.txt": "list" })
    const user = await start(vault)
    await readFile(user, path.replace(/\..*/, ""))
    await editorWith("text")
    let answer: ((error?: Error) => void) | undefined
    vault.before.writeProperties = () =>
      new Promise<void>((resolve, reject) => {
        answer = (error) => (error ? reject(error) : resolve())
      })
    await user.type(await statusField(), "2{Enter}")
    return {
      vault,
      user,
      title: path.replace(".typ", ""),
      answer: (error?: Error) => act(async () => answer?.(error)),
    }
  }

  it.each(["Plan.typ", "Plan.md"])(
    "keeps the temporary tab of %s",
    async (path) => {
      const { title } = await startEditing(path)
      await waitFor(() => expect(mainTabs()).toEqual([title]))
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is saved although its tab closes before the edit is in the text",
    async (path) => {
      const { vault, user, title, answer } = await startEditing(path)
      await user.click(
        main().getByRole("button", { name: `Close ${title}`, hidden: true }),
      )
      await answer()
      await waitFor(() => expect(vault.files[path]).toBe(EDITED))
      await waitFor(() =>
        expect(main().queryByRole("tab", { name: title })).toBeNull(),
      )
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is saved although another file opens before the edit is in the text",
    async (path) => {
      const { vault, user, title, answer } = await startEditing(path)
      await readFile(user, "list.txt")
      await answer()
      await waitFor(() => expect(vault.files[path]).toBe(EDITED))
      await waitFor(() => expect(mainTabs()).toEqual([title, "(list.txt)"]))
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is kept with what is typed before it is in the text",
    async (path) => {
      const { vault, answer } = await startEditing(path)
      const view = await editorWith("text")
      act(() => typeAtEnd(view, " typed"))
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      expect((await statusField()).value).toBe("draft2")
      // The first answer is for the text as it was; so is the second.
      const first = answer
      act(() => typeAtEnd(view, " on"))
      await first()
      act(() => typeAtEnd(view, " and on"))
      await answer()
      await answer()
      await waitFor(() =>
        expect(vault.files[path]).toBe(`${EDITED} typed on and on`),
      )
      expect((await statusField()).value).toBe("draft2")
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s that is refused after more was typed is told of, and both are kept",
    async (path) => {
      const { vault, answer } = await startEditing(path)
      const view = await editorWith("text")
      act(() => typeAtEnd(view, " typed"))
      await answer(new Error("not a value"))
      await answer(new Error("not a value"))
      await screen.findByText(/could not be saved: not a value\. Try/)
      await waitFor(() => expect(vault.files[path]).toBe(`${NOTE} typed`))
      expect((await statusField()).value).toBe("draft2")
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is kept with another one, made after typing",
    async (path) => {
      const { vault, user, answer } = await startEditing(path)
      const view = await editorWith("text")
      act(() => typeAtEnd(view, " typed"))
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      vault.before.writeProperties = undefined
      await user.type(
        main().getByRole("combobox", { name: "New property name" }),
        "owner",
      )
      await user.type(
        main().getByRole("combobox", { name: "New property value" }),
        "me{Enter}",
      )
      await answer()
      await waitFor(() =>
        expect(vault.files[path]).toBe(
          "---\nstatus: draft2\nowner: me\n---\ntext typed",
        ),
      )
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s leaves the properties written in the text meanwhile",
    async (path) => {
      const { vault, user, answer } = await startEditing(path)
      await user.click(main().getByRole("button", { name: "Source" }))
      const view = await editorWith("text")
      act(() =>
        view.dispatch({
          changes: { from: 4, insert: "owner: me\n" },
          userEvent: "input.type",
        }),
      )
      await answer()
      await answer()
      await waitFor(() =>
        expect(vault.files[path]).toBe(
          "---\nowner: me\nstatus: draft2\n---\ntext",
        ),
      )
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s gives way to a newer value written in the text",
    async (path) => {
      const { vault, user, answer } = await startEditing(path)
      await user.click(main().getByRole("button", { name: "Source" }))
      const view = await editorWith("text")
      act(() =>
        view.dispatch({
          changes: { from: 12, to: 17, insert: "done" },
          userEvent: "input.type",
        }),
      )
      await answer()
      await answer()
      await waitFor(() =>
        expect(vault.files[path]).toBe("---\nstatus: done\n---\ntext"),
      )
      await user.click(main().getByRole("button", { name: "Live preview" }))
      await waitFor(async () =>
        expect((await statusField()).value).toBe("done"),
      )
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s that was refused does not come back once deleted in the text",
    async (path) => {
      const { vault, user, answer } = await startEditing(path)
      await answer(new Error("not a value"))
      await screen.findByText(/could not be saved: not a value\. Try/)
      vault.before.writeProperties = undefined
      await user.click(main().getByRole("button", { name: "Source" }))
      const view = await editorWith("text")
      act(() =>
        view.dispatch({
          changes: { from: 4, to: 18, insert: "" },
          userEvent: "delete",
        }),
      )
      await user.click(main().getByRole("button", { name: "Live preview" }))
      await waitFor(() =>
        expect(main().queryByRole("combobox", { name: "status" })).toBeNull(),
      )
      await user.type(
        main().getByRole("combobox", { name: "New property name" }),
        "owner",
      )
      await user.type(
        main().getByRole("combobox", { name: "New property value" }),
        "me{Enter}",
      )
      await waitFor(() =>
        expect(vault.files[path]).toBe("---\nowner: me\n---\ntext"),
      )
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s that was refused is saved with the next one",
    async (path) => {
      const { vault, user, answer } = await startEditing(path)
      await answer(new Error("not a value"))
      await screen.findByText(/could not be saved: not a value\. Try/)
      expect((await statusField()).value).toBe("draft2")
      const view = await editorWith("text")
      act(() => typeAtEnd(view, "typed"))
      await waitFor(() => expect(vault.files[path]).toContain("typed"))

      vault.before.writeProperties = undefined
      await user.type(
        main().getByRole("combobox", { name: "New property name" }),
        "owner",
      )
      await user.type(
        main().getByRole("combobox", { name: "New property value" }),
        "me{Enter}",
      )
      await waitFor(() =>
        expect(vault.files[path]).toContain("status: draft2\nowner: me\n"),
      )
      expect(main().queryByRole("alert")).toBeNull()
      expect((await statusField()).value).toBe("draft2")
    },
  )

  it("that was refused is not lost to a rename", async () => {
    const { vault, user, answer } = await startEditing("Plan.md")
    await answer(new Error("not a value"))
    await screen.findByText(/could not be saved: not a value\. Try/)
    await rename(user, "Plan", "Thoughts")
    await screen.findByText(/Plan\.md could not be saved: not a value/)
    expect(vault.files["Plan.md"]).toBeDefined()
    expect((await statusField()).value).toBe("draft2")
  })

  it("is saved although its tab moves to another panel before it is in the text", async () => {
    const { vault, user, answer } = await startEditing("Plan.typ")
    await openFromTree(user, "list.txt")
    await answer()
    await waitFor(() => expect(vault.files["Plan.typ"]).toBe(EDITED))
    await user.click(main().getByRole("tab", { name: "Plan" }))
    await user.type(await statusField(), "3{Enter}")
    dragTab(main().getByRole("tab", { name: "Plan" }), {
      panel: screen.getByRole("region", { name: "Panel 1" }),
      at: "right",
    })
    await answer()
    await waitFor(() =>
      expect(vault.files["Plan.typ"]).toBe(EDITED.replace("2", "23")),
    )
    await screen.findByRole("region", { name: "Panel 2" })
  })

  it.each(["Plan.typ", "Plan.md"])(
    "in %s that is refused keeps the tab and what was typed, until discarded",
    async (path) => {
      const { vault, user, title, answer } = await startEditing(path)
      await readFile(user, "list.txt")
      await answer(new Error("not a value"))
      await screen.findByText(`${title} could not be saved: not a value`)
      expect((await statusField()).value).toBe("draft2")
      expect(mainTabs()).toEqual([title])
      // Also when asked again, and once other edits are saved.
      const view = await editorWith("text")
      act(() => typeAtEnd(view, "typed"))
      await waitFor(() => expect(vault.files[path]).toContain("typed"))
      await readFile(user, "list.txt")
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      expect(mainTabs()).toEqual([title])
      expect((await statusField()).value).toBe("draft2")

      await user.click(main().getByRole("button", { name: "Discard" }))
      expect((await statusField()).value).toBe("draft")
      expect(main().queryByRole("alert")).toBeNull()
      await readFile(user, "list.txt")
      await waitFor(() => expect(mainTabs()).toEqual([title, "(list.txt)"]))
      expect(vault.files[path]).toContain("status: draft\n")
    },
  )
})

describe("a property typed and not entered yet", () => {
  const NOTE = "---\nstatus: draft\n---\ntext"
  const EDITED = "---\nstatus: draft2\n---\ntext"
  async function startTyping(path: string) {
    const vault = memoryVault({ [path]: NOTE, "list.txt": "list" })
    const { host, askToClose } = shellWindow()
    const user = await start(vault, undefined, host)
    await readFile(user, path.replace(/\..*/, ""))
    await editorWith("text")
    await user.type(await statusField(), "2")
    return { vault, user, host, askToClose }
  }

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is saved as its tab closes from the command palette",
    async (path) => {
      const { vault, user } = await startTyping(path)
      await command(user, /^Close current tab/)
      await waitFor(() => expect(vault.files[path]).toBe(EDITED))
      await waitFor(() => expect(mainTabs()).toEqual(["New tab"]))
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is saved as its tab closes with the focus still in it",
    async (path) => {
      const { vault } = await startTyping(path)
      act(() =>
        main()
          .getByRole("button", { name: /^Close Plan/, hidden: true })
          .click(),
      )
      await waitFor(() => expect(mainTabs()).toEqual(["New tab"]))
      expect(vault.files[path]).toBe(EDITED)
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is saved before the window closes",
    async (path) => {
      const { vault, host, askToClose } = await startTyping(path)
      await askToClose()
      await waitFor(() => expect(host.close).toHaveBeenCalledOnce())
      expect(vault.files[path]).toBe(EDITED)
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s that is refused keeps the window",
    async (path) => {
      const { vault, host, askToClose } = await startTyping(path)
      vault.before.writeProperties = async () => {
        throw new Error("not a value")
      }
      await askToClose()
      await within(await dialog()).findByText(/could not be saved: not a value/)
      expect(host.close).not.toHaveBeenCalled()
      expect(
        main().getByRole<HTMLInputElement>("combobox", {
          name: "status",
          hidden: true,
        }).value,
      ).toBe("draft2")
    },
  )

  it.each(["Plan.typ", "Plan.md"])(
    "in %s is saved with what is typed as its tab waits to close",
    async (path) => {
      const { vault, user } = await startTyping(path)
      let answer: (() => void) | undefined
      vault.before.writeProperties = () =>
        new Promise<void>((resolve) => {
          answer = resolve
        })
      act(() =>
        main()
          .getByRole("button", { name: /^Close Plan/, hidden: true })
          .click(),
      )
      await user.type(await statusField(), "3")
      vault.before.writeProperties = undefined
      await act(async () => answer?.())
      await waitFor(() => expect(mainTabs()).toEqual(["New tab"]))
      expect(vault.files[path]).toBe(EDITED.replace("2", "23"))
    },
  )

  it("is saved as the page is left, which asks first", async () => {
    const { vault } = await startTyping("Plan.md")
    expect(leavePage()).toBe(true)
    await waitFor(() => expect(vault.files["Plan.md"]).toBe(EDITED))
    await waitFor(() => expect(leavePage()).toBe(false))
  })
})

const startDesktop = (vault: Vault) =>
  start(vault, undefined, undefined, undefined, "desktop")
const press = (user: User) => user.keyboard("{Control>}w{/Control}")

/** The right sidebar's tabs, and whether each is the one that shows. */
const rightTabs = () =>
  within(screen.getByRole("region", { name: "Right sidebar panel" }))
    .getAllByRole("tab")
    .map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])

describe("Ctrl+W on the desktop", () => {
  it("saves and closes the tabs one by one, and then does nothing", async () => {
    const vault = memoryVault({ "Plan.md": "text\n", "Other.md": "other\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Plan")
    const plan = await editorWith("text")
    act(() => plan.focus())
    act(() => typeAtEnd(plan, "typed"))

    await press(user)
    await waitFor(() => expect(mainTabs()).toEqual(["Other.md"]))
    expect(vault.files["Plan.md"]).toBe("text\ntyped")
    // The keyboard goes on in the panel, not at the top of the page.
    expect(document.activeElement).toBe(
      main().getByRole("tab", { name: "Other.md" }),
    )
    await press(user)
    await waitFor(() => expect(mainTabs()).toEqual(["New tab"]))
    const last = new KeyboardEvent("keydown", {
      key: "w",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => void document.body.dispatchEvent(last))
    // Else the webview could take the key for its own.
    expect(last.defaultPrevented).toBe(true)
    expect(mainTabs()).toEqual(["New tab"])
    expect(main().queryByRole("button", { name: "Close New tab" })).toBeNull()
    expect(screen.getByRole("heading", { name: "Notes" })).toBeTruthy()
  })

  it("keeps a tab whose save is refused, with its text", async () => {
    const vault = memoryVault({ "Plan.md": "text\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Plan")
    const plan = await editorWith("text")
    vault.failing.add("Plan.md")
    act(() => typeAtEnd(plan, "typed"))
    await press(user)
    expect((await screen.findAllByText(/disk full/)).length).toBeGreaterThan(0)
    expect(mainTabs()).toEqual(["Plan.md"])
    expect(plan.state.doc.toString()).toBe("text\ntyped")
  })

  it("closes one tab for a key held down, and none behind a dialog", async () => {
    const vault = memoryVault({ "Plan.md": "text\n", "Other.md": "other\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Other")
    await openFromTree(user, "Plan")
    await user.keyboard("{Control>}p{/Control}")
    await screen.findByRole("dialog", { name: "Command palette" })
    await press(user)
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy()
    await user.keyboard("{Escape}")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(mainTabs()).toHaveLength(2)

    await user.keyboard("{Control>}{w>3/}{/Control}")
    await waitFor(() => expect(mainTabs()).toEqual(["Other.md"]))
  })

  it("closes a drawing that has the focus, once it is saved", async () => {
    const vault = memoryVault({ [SKETCH]: "one", "Plan.md": "text\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Plan")
    const { answer, ask, heard } = await drawingPage(user, SKETCH)
    expect(heard).toHaveBeenCalledWith({
      rocky: 1,
      event: "shortcuts",
      keys: ["Mod+T", "Mod+W"],
      link: "Mod+K",
    })
    // One the page was not given is not its to press.
    await ask({ rocky: 1, event: "shortcut", key: "Mod+P" })
    expect(screen.queryByRole("dialog")).toBeNull()
    await ask({ rocky: 1, event: "shortcut", key: "Mod+W" })
    await answer()
    await waitFor(() => expect(mainTabs()).toEqual(["Plan.md"]))
  })

  it("leaves a permanent tool where it is", async () => {
    const user = await startDesktop(memoryVault({ "Plan.md": "text\n" }))
    await openFromTree(user, "Plan")
    // Next to a note, a tool can be what the panel in use shows.
    dragTab(screen.getByRole("tab", { name: "Plan.md" }), { edge: "right" })
    dragTab(screen.getByRole("tab", { name: "Backlinks" }), {
      panel: screen.getByRole("region", { name: "Right sidebar panel" }),
      at: "centre",
    })
    const before = rightTabs()
    expect(before).toContainEqual(["Backlinks", "true"])
    expect(before).toContainEqual(["Plan.md", "false"])
    await press(user)
    expect(rightTabs()).toEqual(before)
    await user.keyboard("{Control>}p{/Control}")
    const entry = await screen.findByRole("button", {
      name: /^Close current tab/,
    })
    expect(entry).toHaveProperty("disabled", true)
  })

  it("does nothing on the web, where the palette shows no shortcut", async () => {
    const user = await start(memoryVault({ "Plan.md": "text\n" }))
    await openFromTree(user, "Plan")
    await press(user)
    expect(mainTabs()).toEqual(["Plan.md"])
    await user.keyboard("{Control>}p{/Control}")
    const entry = await screen.findByRole("button", {
      name: /^Close current tab/,
    })
    expect(entry.textContent).not.toContain("Ctrl")
  })
})

const pressNew = (user: User) => user.keyboard("{Control>}t{/Control}")
const newTabs = () => main().getAllByRole("tab", { name: "New tab" })

describe("Ctrl+T on the desktop", () => {
  it("opens a New tab each time, with the focus, and saves what it covers", async () => {
    const vault = memoryVault({ "Plan.md": "text\n", "Other.md": "other\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Plan")
    const plan = await editorWith("text")
    act(() => plan.focus())
    act(() => typeAtEnd(plan, "typed"))

    await pressNew(user)
    await waitFor(() => expect(mainTabs()).toEqual(["Plan.md", "New tab"]))
    expect(vault.files["Plan.md"]).toBe("text\ntyped")
    await waitFor(() => expect(document.activeElement).toBe(newTabs()[0]))
    await pressNew(user)
    expect(mainTabs()).toEqual(["Plan.md", "New tab", "New tab"])
    expect(document.activeElement).toBe(newTabs()[1])

    // Held down, it opens one.
    await user.keyboard("{Control>}{t>3/}{/Control}")
    expect(newTabs()).toHaveLength(3)

    await openFromTree(user, "Other")
    await waitFor(() =>
      expect(mainTabs()).toEqual(["Plan.md", "New tab", "New tab", "Other.md"]),
    )
  })

  it("stays in the note when its save is refused", async () => {
    const vault = memoryVault({ "Plan.md": "text\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Plan")
    const plan = await editorWith("text")
    vault.failing.add("Plan.md")
    act(() => typeAtEnd(plan, "typed"))
    await pressNew(user)
    expect((await screen.findAllByText(/disk full/)).length).toBeGreaterThan(0)
    expect(mainTabs()).toEqual(["Plan.md"])
    expect(plan.state.doc.toString()).toBe("text\ntyped")
  })

  it("opens one from a drawing that has the focus, once it is saved", async () => {
    const vault = memoryVault({ [SKETCH]: "one" })
    const user = await startDesktop(vault)
    const { answer, ask } = await drawingPage(user, SKETCH)
    await ask({ rocky: 1, event: "shortcut", key: "Mod+T" })
    await answer()
    await waitFor(() => expect(newTabs()).toHaveLength(1))
    await waitFor(() => expect(document.activeElement).toBe(newTabs()[0]))
  })

  it("does nothing on the web, where the palette and a button open one", async () => {
    const user = await start(memoryVault({ "Plan.md": "text\n" }))
    await openFromTree(user, "Plan")
    await pressNew(user)
    expect(mainTabs()).toEqual(["Plan.md"])

    await command(user, /^New tab$/)
    await waitFor(() => expect(document.activeElement).toBe(newTabs()[0]))
    const button = main().getByRole("button", { name: "New tab" })
    expect(button.title).toBe("New tab")
    await user.click(button)
    expect(document.activeElement).toBe(newTabs()[1])
  })

  it("opens beside the welcome note when no vault is open", async () => {
    const user = userEvent.setup()
    render(<App platform="desktop" />)
    await pressNew(user)
    expect(mainTabs()).toEqual(["Welcome to Rocky", "New tab"])
    await user.click(main().getByRole("tab", { name: "Welcome to Rocky" }))
    await user.click(newTabs()[0])
    expect(newTabs()[0].getAttribute("aria-selected")).toBe("true")
  })
})

/** With the keyboard: a pointer's way into a submenu needs a layout. */
const openSubmenu = async (user: User, name: string) => {
  fireEvent.contextMenu(tree().getByRole("treeitem", { name }))
  const item = await screen.findByRole("menuitem", { name: "Copy path" })
  act(() => item.focus())
  await user.keyboard("{ArrowRight}")
  return within(await screen.findByRole("menu", { name: "Copy path" }))
}
const pickPath = async (user: User, name: string, from: string) => {
  const menu = await openSubmenu(user, name)
  act(() => menu.getByRole("menuitem", { name: from }).focus())
  await user.keyboard("{Enter}")
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
}
const copied = () => navigator.clipboard.readText()
const ideas = () => ({ "Work/My ideas.typ": "ideas", "Plan.typ": "plan" })

describe("Copy path", () => {
  it("puts exactly the path of a file or folder on the clipboard", async () => {
    const user = await startDesktop(memoryVault(ideas()))
    await pickPath(user, "My ideas", "From vault folder")
    expect(await copied()).toBe("Work/My ideas.typ")
    await pickPath(user, "My ideas", "From system root")
    expect(await copied()).toBe("/home/me/Notes/Work/My ideas.typ")
    await pickPath(user, "Work", "From vault folder")
    expect(await copied()).toBe("Work")
    await pickPath(user, "Work", "From system root")
    expect(await copied()).toBe("/home/me/Notes/Work")
  })

  it("copies the open file's with commands", async () => {
    const user = await startDesktop(memoryVault(ideas()))
    await openFromTree(user, "My ideas")
    await command(user, /^Copy the open file's path from the vault folder/)
    expect(await copied()).toBe("Work/My ideas.typ")
    await command(user, /^Copy the open file's path from the system root/)
    expect(await copied()).toBe("/home/me/Notes/Work/My ideas.typ")
  })

  it("offers only the path in the vault where the system's is not known", async () => {
    const user = await start(memoryVault(ideas()))
    const menu = await openSubmenu(user, "Plan")
    expect(
      menu.getAllByRole("menuitem").map((each) => each.textContent),
    ).toEqual(["From vault folder"])
    await user.keyboard("{Escape}{Escape}{Control>}p{/Control}")
    expect(
      await screen.findByRole("button", { name: /path from the vault folder/ }),
    ).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: /path from the system root/ }),
    ).toBeNull()
  })

  it("says when nothing was copied, until a copy works", async () => {
    const user = await start(memoryVault(ideas()))
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(new Error("not allowed"))
    await pickPath(user, "Plan", "From vault folder")
    const failed = "The path of Plan.typ could not be copied: not allowed"
    expect(await screen.findByText(failed)).toBeTruthy()
    write.mockRestore()
    await pickPath(user, "Work", "From vault folder")
    await waitFor(() => expect(screen.queryByText(failed)).toBeNull())
  })

  it("says so in a page that has no clipboard", async () => {
    const user = await start(memoryVault(ideas()))
    vi.spyOn(navigator, "clipboard", "get").mockReturnValue(
      undefined as unknown as Clipboard,
    )
    onTestFinished(() => void vi.restoreAllMocks())
    await pickPath(user, "Plan", "From vault folder")
    expect(
      await screen.findByText(
        /^The path of Plan\.typ could not be copied: .*HTTPS/,
      ),
    ).toBeTruthy()
  })
})

const menuOf = async (name: string) => {
  fireEvent.contextMenu(tree().getByRole("treeitem", { name }))
  return within(await screen.findByRole("menu"))
}

const pick = async (user: User, name: string, item: string) =>
  user.click((await menuOf(name)).getByRole("menuitem", { name: item }))

describe("Open in default app, and Show in system explorer", () => {
  /** A vault on a shell that can do both, and what it was asked to do. */
  const outside = (files: Record<string, string>) => {
    const vault = memoryVault(files)
    const asked: string[] = []
    const failing: { why?: string } = {}
    const ask = (what: string) => async (path: string) => {
      asked.push(`${what} ${path}: ${files[path] ?? "folder"}`)
      if (failing.why) throw new Error(failing.why)
    }
    vault.client.openFile = ask("open")
    vault.client.showInExplorer = ask("show")
    return { ...vault, asked, noApp: failing }
  }
  const APP = "Open in default app"
  const EXPLORER = "Show in system explorer"

  it("opens a note in its app, and shows files and folders", async () => {
    const vault = outside(ideas())
    const user = await startDesktop(vault)
    await pick(user, "My ideas", APP)
    await pick(user, "My ideas", EXPLORER)
    await pick(user, "Work", EXPLORER)
    await waitFor(() =>
      expect(vault.asked).toEqual([
        "open Work/My ideas.typ: ideas",
        "show Work/My ideas.typ: ideas",
        "show Work: folder",
      ]),
    )
    expect((await menuOf("Work")).queryByText(APP)).toBeNull()
  })

  it("does both to the open file with commands", async () => {
    const vault = outside(ideas())
    const user = await startDesktop(vault)
    await openFromTree(user, "Plan")
    await command(user, /^Open the open file in its default app/)
    await command(user, /^Show the open file in the system explorer/)
    await waitFor(() =>
      expect(vault.asked).toEqual([
        "open Plan.typ: plan",
        "show Plan.typ: plan",
      ]),
    )
  })

  it("saves what was typed before the app reads the file", async () => {
    const vault = outside({ "Plan.md": "text\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Plan")
    const plan = await editorWith("text")
    act(() => typeAtEnd(plan, "typed"))
    await pick(user, "Plan", APP)
    await waitFor(() =>
      expect(vault.asked).toEqual(["open Plan.md: text\ntyped"]),
    )
  })

  it("opens nothing when the edits cannot be saved, and says so", async () => {
    const vault = outside({ "Plan.md": "text\n" })
    const user = await startDesktop(vault)
    await openFromTree(user, "Plan")
    const plan = await editorWith("text")
    vault.failing.add("Plan.md")
    act(() => typeAtEnd(plan, "typed"))
    await pick(user, "Plan", APP)
    expect(
      await screen.findByText(
        /^Plan\.md could not be opened in its default app: .*disk full/s,
      ),
    ).toBeTruthy()
    expect(vault.asked).toEqual([])
  })

  it.each([
    [APP, "Plan.typ could not be opened in its default app: no app"],
    [EXPLORER, "Plan.typ could not be shown in the system explorer: no app"],
  ])("says why %s failed, until it works", async (item, message) => {
    const vault = outside(ideas())
    const user = await startDesktop(vault)
    vault.noApp.why = "no app"
    await pick(user, "Plan", item)
    expect(await screen.findByText(message)).toBeTruthy()
    // Another file's success does not make this one's failure go away.
    vault.noApp.why = undefined
    await pick(user, "My ideas", item)
    await waitFor(() => expect(vault.asked).toHaveLength(2))
    expect(screen.getByText(message)).toBeTruthy()
    await pick(user, "Plan", item)
    await waitFor(() => expect(screen.queryByText(message)).toBeNull())
  })

  it.each([
    ["a browser", undefined, memoryVault],
    ["Android, which opens files too", "android", outside],
    ["a shell that can do neither", "desktop", memoryVault],
  ] as const)("is not there in %s", async (_, platform, make) => {
    const vault = make(ideas())
    const user = await start(vault, undefined, undefined, undefined, platform)
    const menu = await menuOf("Plan")
    expect(menu.getByText("Copy path")).toBeTruthy()
    expect(menu.queryByText(APP)).toBeNull()
    expect(menu.queryByText(EXPLORER)).toBeNull()
    await user.keyboard("{Escape}{Control>}p{/Control}")
    await screen.findByRole("button", { name: /path from the vault folder/ })
    expect(
      screen.queryByRole("button", { name: /default app|system explorer/ }),
    ).toBeNull()
  })
})

const tabMenu = async (name: string) => {
  fireEvent.contextMenu(screen.getByRole("tab", { name }))
  return within(await screen.findByRole("menu"))
}

describe("Export to PDF…", () => {
  const PDF = new Uint8Array([1, 2, 3])
  const EXPORT = { name: "Export to PDF…" }
  type SaveAs = NonNullable<SelectedFilesHost["saveAs"]>

  async function startExporting({
    vault = memoryVault({ "Work/Plan.typ": "plan", "Ideas.md": "ideas" }),
    makePdf = vi.fn<PdfExporter>(async () => ({ pdf: PDF })),
    saveAs = vi.fn<SaveAs>(async () => true),
    platform = "desktop" as PluginPlatform,
    disk = { text: "outside", full: false },
    pagePrinter = undefined as PagePrinter | undefined,
  } = {}) {
    const user = await start(
      vault,
      platform === "desktop"
        ? { ...outsideHost("Loose.typ", disk), saveAs }
        : undefined,
      undefined,
      undefined,
      platform,
      makePdf,
      pagePrinter,
    )
    return { user, vault, makePdf, saveAs }
  }
  const exportFrom = async (user: User, name: string) =>
    user.click((await tabMenu(name)).getByRole("menuitem", EXPORT))

  it("saves what is typed, saved or not, under the note's name", async () => {
    const { user, vault, makePdf, saveAs } = await startExporting()
    await openFromTree(user, "Plan")
    const plan = await editorWith("plan")
    vault.failing.add("Work/Plan.typ")
    act(() => typeAtEnd(plan, " typed"))
    await exportFrom(user, "Plan")
    await waitFor(() => expect(saveAs.mock.calls).toEqual([["Plan.pdf", PDF]]))
    expect(makePdf.mock.calls).toEqual([
      [{ path: "Work/Plan.typ", text: "plan typed" }],
    ])
    await waitFor(() => expect(screen.queryByText(/^Exporting/)).toBeNull())
  })

  it("is a command, for the open note while a tool has the focus too", async () => {
    const { user, saveAs } = await startExporting()
    await openFromTree(user, "Plan")
    await editorWith("plan")
    await user.click(tree().getByRole("treeitem", { name: "Work" }))
    await command(user, /^Export to PDF/)
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce())
  })

  it("exports a tab that is behind another, and a file from outside", async () => {
    const { user, makePdf } = await startExporting()
    await openFromTree(user, "Plan")
    await editorWith("plan")
    await command(user, /^Open file…/)
    await editorWith("outside")
    await exportFrom(user, "Plan")
    await waitFor(() => expect(makePdf).toHaveBeenCalledTimes(1))
    await exportFrom(user, "Loose.typ (outside vault)")
    await waitFor(() => expect(makePdf).toHaveBeenCalledTimes(2))
    expect(makePdf.mock.calls.map(([{ text }]) => text)).toEqual([
      "plan",
      "outside",
    ])
  })

  it("saves nothing of a note with errors, and shows them until it works", async () => {
    const results: PdfResult[] = [
      {
        errors: [
          { message: "unclosed delimiter", line: 3 },
          { message: "unknown variable: x", file: "/parts.typ", line: 2 },
          { message: "third" },
          { message: "fourth" },
        ],
      },
      { pdf: PDF },
    ]
    const { user, saveAs } = await startExporting({
      makePdf: vi.fn<PdfExporter>(async () => results.shift()!),
    })
    await openFromTree(user, "Plan")
    await editorWith("plan")
    await exportFrom(user, "Plan")
    const shown =
      "Plan could not be exported to PDF: unclosed delimiter (line 3); unknown variable: x (line 2 of parts.typ); third; and 1 more"
    expect(await screen.findByText(shown)).toBeTruthy()
    expect(saveAs).not.toHaveBeenCalled()
    await exportFrom(user, "Plan")
    await waitFor(() => expect(saveAs).toHaveBeenCalledOnce())
    await waitFor(() => expect(screen.queryByText(shown)).toBeNull())
  })

  it("says that it is under way, while the note can be edited", async () => {
    let finish!: (result: PdfResult) => void
    const pdf = new Promise<PdfResult>((resolve) => {
      finish = resolve
    })
    const { user, makePdf, saveAs } = await startExporting({
      makePdf: vi.fn<PdfExporter>(() => pdf),
      saveAs: vi.fn<SaveAs>(async () => {
        throw new Error("disk full")
      }),
    })
    await openFromTree(user, "Plan")
    const plan = await editorWith("plan")
    await exportFrom(user, "Plan")
    expect(await screen.findByText("Exporting Plan to PDF…")).toBeTruthy()
    // Once is enough.
    await exportFrom(user, "Plan")
    act(() => typeAtEnd(plan, " typed"))
    expect(plan.state.doc.toString()).toBe("plan typed")
    finish({ pdf: PDF })
    expect(
      await screen.findByText("Plan could not be exported to PDF: disk full"),
    ).toBeTruthy()
    expect(makePdf).toHaveBeenCalledOnce()
    expect(saveAs).toHaveBeenCalledOnce()
  })

  it("prints a Markdown note with what is typed, and saves that", async () => {
    const pagePrinter = vi.fn<(page: Document) => Promise<Uint8Array>>(
      async () => PDF,
    )
    const { user, vault, makePdf, saveAs } = await startExporting({
      pagePrinter,
    })
    await openFromTree(user, "Ideas")
    const editor = await editorWith("ideas")
    vault.failing.add("Ideas.md")
    act(() => typeAtEnd(editor, " **typed**"))
    await exportFrom(user, "Ideas.md")
    await waitFor(() => expect(saveAs.mock.calls).toEqual([["Ideas.pdf", PDF]]))
    const [printed] = pagePrinter.mock.calls[0] ?? []
    expect(printed?.title).toBe("Ideas")
    expect(printed?.body.textContent).toBe("ideas typed")
    expect(printed?.querySelector("strong")?.textContent).toBe("typed")
    expect(makePdf).not.toHaveBeenCalled()
  })

  it("is not there for what this app cannot make a PDF of", async () => {
    const { user } = await startExporting()
    await openFromTree(user, "Ideas")
    await editorWith("ideas")
    expect(
      (await tabMenu("Ideas.md")).queryByRole("menuitem", EXPORT),
    ).toBeNull()
    await user.keyboard("{Escape}{Control>}p{/Control}")
    const item = await screen.findByRole("button", { name: /^Export to PDF/ })
    expect((item as HTMLButtonElement).disabled).toBe(true)

    cleanup()
    const android = await startExporting({ platform: "android" })
    await openFromTree(android.user, "Plan")
    await editorWith("plan")
    expect((await tabMenu("Plan")).queryByRole("menuitem", EXPORT)).toBeNull()
  })
})
