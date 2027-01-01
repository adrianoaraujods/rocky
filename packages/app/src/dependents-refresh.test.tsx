// Added by Rocky (not from Typbase).
//
// Saving a note refreshes the open notes that use it (issue #68, ADR-0024),
// through the public App UI and a real CodeMirror editor.

import { EditorView } from "@codemirror/view"
import type {
  Client,
  TreeNode,
  VaultDelta,
  WorkspaceSettings,
} from "@rocky/client"
import type { Engine, NoteInput } from "@rocky/engine"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"
import { serializeLayout } from "./layout-persist.ts"
import { initialLayout, layout } from "./layout.ts"
import { TOOLS } from "./test-tools.ts"

afterEach(cleanup)

// CodeMirror measures text through Range, whose geometry jsdom does not
// implement. A single rectangle is enough for these editor interactions.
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
  getBoundingClientRect: {
    configurable: true,
    value: () => textRect,
  },
  getClientRects: {
    configurable: true,
    value: () => [textRect],
  },
})

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image"],
}

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

function fakeClient(saved: string | null = null): {
  client: Client
  dependentReads: string[]
  changed: (delta: VaultDelta) => Promise<void>
} {
  const open: Record<string, string> = {
    "Ideas.typ": "= Ideas\n",
    "Plan.typ": "= Plan\n",
    "Work.typ": "= Work\n",
  }
  const dependentReads: string[] = []
  const watchers = new Set<(delta: VaultDelta) => void>()
  const client: Client = {
    async openVault() {},
    async tree() {
      const children: TreeNode[] = Object.keys(open).map((path) => ({
        name: path,
        path,
        kind: "note",
        children: [],
      }))
      children.push({
        name: "logo.png",
        path: "logo.png",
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
      return saved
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
    async dependents(path) {
      dependentReads.push(path)
      return path === "Plan.typ" || path === "logo.png" ? ["Work.typ"] : []
    },
    watchVault(onDelta) {
      watchers.add(onDelta)
      return () => {
        watchers.delete(onDelta)
      }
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
  return {
    client,
    dependentReads,
    async changed(delta) {
      await act(async () => {
        for (const watch of watchers) watch(delta)
      })
    },
  }
}

function fakeEngine(): Engine & {
  compiles: NoteInput[]
  invalidated: string[][]
  /** The notes the engine says asked for a file. */
  readers: string[]
} {
  const compiles: NoteInput[] = []
  const invalidated: string[][] = []
  const readers: string[] = []
  return {
    compiles,
    invalidated,
    readers,
    async compile(input) {
      compiles.push(input)
      return { frames: [], defs: null, diagnostics: [] }
    },
    highlight: async () => [],
    prose: async () => [],
    complete: async () => null,
    hover: async () => null,
    configure: async () => {},
    async invalidate(paths) {
      invalidated.push(paths)
      return readers
    },
    dispose() {},
  }
}

function picks(): () => Promise<{ kind: "folder"; path: string }> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

/**
 * Work, Ideas and Plan in a panel each. Building this by clicking took most
 * of the test's time, which then ran out on a busy machine.
 */
function threePanels(): string {
  let state = initialLayout(TOOLS)
  for (const name of ["Work", "Ideas", "Plan"]) {
    if (name !== "Work") state = layout(state, { type: "splitPanel" })
    const note = { path: `${name}.typ`, name, text: "" }
    state = layout(state, { type: "openNote", note })
  }
  return serializeLayout(state)
}

/** Clicks, and waits for all that the click starts, however long it takes. */
async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element)
  })
}

function compileCount(engine: { compiles: NoteInput[] }, path: string): number {
  return engine.compiles.filter((input) => input.path === path).length
}

describe("refreshing dependents after a save", () => {
  it("invalidates the saved note and recompiles its open dependent only", async () => {
    const { client, dependentReads } = fakeClient(threePanels())
    const engine = fakeEngine()
    render(
      <App
        initialTheme="light"
        client={client}
        engine={engine}
        pickVault={picks()}
      />,
    )

    await click(screen.getByText("Open folder…"))
    await waitFor(() => {
      expect(compileCount(engine, "Work.typ")).toBeGreaterThan(0)
      expect(compileCount(engine, "Ideas.typ")).toBeGreaterThan(0)
      expect(compileCount(engine, "Plan.typ")).toBeGreaterThan(0)
    })
    const workBefore = compileCount(engine, "Work.typ")
    const ideasBefore = compileCount(engine, "Ideas.typ")

    const plan = EditorView.findFromDOM(screen.getByLabelText("Plan source"))
    act(() => plan?.dispatch({ changes: { from: 0, insert: "!" } }))
    expect(await screen.findByText("Saved")).toBeTruthy()

    await waitFor(() => {
      expect(compileCount(engine, "Work.typ")).toBe(workBefore + 1)
    })
    expect(engine.invalidated).toEqual([["/"], ["/Plan.typ"]])
    expect(dependentReads).toEqual(["Plan.typ"])
    expect(compileCount(engine, "Ideas.typ")).toBe(ideasBefore)
  })

  it("refreshes an open dependent when an image changes outside Rocky", async () => {
    const { client, dependentReads, changed } = fakeClient()
    const engine = fakeEngine()
    render(
      <App
        initialTheme="light"
        client={client}
        engine={engine}
        pickVault={picks()}
      />,
    )

    await click(screen.getByText("Open folder…"))
    await click(await screen.findByRole("button", { name: "Work" }))
    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBeGreaterThan(0),
    )
    const workBefore = compileCount(engine, "Work.typ")

    await changed({ added: [], removed: [], changed: ["logo.png"] })

    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBe(workBefore + 1),
    )
    expect(engine.invalidated).toEqual([["/"], ["/logo.png"]])
    expect(dependentReads).toEqual(["logo.png"])
  })

  it("refreshes an open note that computes the path of a file that changed, and no other", async () => {
    const { client, changed } = fakeClient(threePanels())
    const engine = fakeEngine()
    render(
      <App
        initialTheme="light"
        client={client}
        engine={engine}
        pickVault={picks()}
      />,
    )
    await click(screen.getByText("Open folder…"))
    await waitFor(() => {
      expect(compileCount(engine, "Work.typ")).toBeGreaterThan(0)
      expect(compileCount(engine, "Ideas.typ")).toBeGreaterThan(0)
    })
    const before = engine.compiles.length

    // Work names the picture, so only it is refreshed.
    engine.readers.push("Work.typ")
    await changed({ added: [], removed: [], changed: ["logo.png"] })
    await waitFor(() => expect(engine.compiles.length).toBe(before + 1))

    // Ideas read it too, but the index does not know. Plan did not.
    engine.readers.push("Ideas.typ")
    await changed({ added: [], removed: [], changed: ["logo.png"] })
    await waitFor(() => expect(engine.compiles.length).toBe(before + 3))
  })

  it("renders the open notes once when a great many files change", async () => {
    const { client, dependentReads, changed } = fakeClient()
    const engine = fakeEngine()
    render(
      <App
        initialTheme="light"
        client={client}
        engine={engine}
        pickVault={picks()}
      />,
    )
    await click(screen.getByText("Open folder…"))
    await click(await screen.findByRole("button", { name: "Work" }))
    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBeGreaterThan(0),
    )
    const workBefore = compileCount(engine, "Work.typ")

    const added = Array.from({ length: 1000 }, (_, index) => `${index}.png`)
    await changed({ added, removed: [], changed: [] })

    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBe(workBefore + 1),
    )
    expect(engine.invalidated).toEqual([["/"], added.map((path) => `/${path}`)])
    expect(dependentReads).toEqual([])
  })
})
