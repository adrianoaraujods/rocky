// Added by Rocky (not from Typbase).
//
// Saving a note refreshes the open notes that use it (issue #68, ADR-0024),
// through the public App UI and a real CodeMirror editor.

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
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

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

function fakeClient(): {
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
    writeFileBytes: unused,
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    readProperties: unused,
    listNotes: unused,
    writeProperties: unused,
    trash: unused,
    removeClone: unused,
    resolveLink: unused,
    linkTarget: unused,
    noteHeadings: unused,
    search: unused,
    pendingText: async () => [],
    setText: async () => undefined,
    clearText: async () => undefined,
    backlinks: unused,
    usedBy: unused,
    readFile: unused,
    writeFile: unused,
    listPlugins: async () => [],
    readPluginFile: unused,
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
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
} {
  const compiles: NoteInput[] = []
  const invalidated: string[][] = []
  return {
    compiles,
    invalidated,
    async compile(input) {
      compiles.push(input)
      return { frames: [], defs: null, diagnostics: [] }
    },
    highlight: async () => [],
    complete: async () => null,
    hover: async () => null,
    configure: async () => {},
    async invalidate(paths) {
      invalidated.push(paths)
    },
    dispose() {},
  }
}

function picks(): () => Promise<{ kind: "folder"; path: string }> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

function panels(): HTMLElement[] {
  return screen
    .getAllByRole("region", { name: /Panel \d+/ })
    .filter((element) => element.tagName === "SECTION")
}

function compileCount(engine: { compiles: NoteInput[] }, path: string): number {
  return engine.compiles.filter((input) => input.path === path).length
}

describe("refreshing dependents after a save", () => {
  it("invalidates the saved note and recompiles its open dependent only", async () => {
    const { client, dependentReads } = fakeClient()
    const engine = fakeEngine()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={client}
        engine={engine}
        pickVault={picks()}
      />,
    )

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Work" }))
    await user.click(
      within(panels()[0]).getByRole("button", { name: "Split panel" }),
    )
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await user.click(
      within(panels()[1]).getByRole("button", { name: "Split panel" }),
    )
    await user.click(screen.getByRole("button", { name: "Plan" }))

    await waitFor(() => {
      expect(compileCount(engine, "Work.typ")).toBeGreaterThan(0)
      expect(compileCount(engine, "Ideas.typ")).toBeGreaterThan(0)
      expect(compileCount(engine, "Plan.typ")).toBeGreaterThan(0)
    })
    const workBefore = compileCount(engine, "Work.typ")
    const ideasBefore = compileCount(engine, "Ideas.typ")

    await user.type(screen.getByRole("textbox", { name: "Plan source" }), "!")
    expect(await screen.findByText("Saved")).toBeTruthy()

    await waitFor(() => {
      expect(compileCount(engine, "Work.typ")).toBe(workBefore + 1)
    })
    expect(engine.invalidated).toEqual([["/Plan.typ"]])
    expect(dependentReads).toEqual(["Plan.typ"])
    expect(compileCount(engine, "Ideas.typ")).toBe(ideasBefore)
  })

  it("refreshes an open dependent when an image changes outside Rocky", async () => {
    const { client, dependentReads, changed } = fakeClient()
    const engine = fakeEngine()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={client}
        engine={engine}
        pickVault={picks()}
      />,
    )

    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Work" }))
    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBeGreaterThan(0),
    )
    const workBefore = compileCount(engine, "Work.typ")

    await changed({ added: [], removed: [], changed: ["logo.png"] })

    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBe(workBefore + 1),
    )
    expect(engine.invalidated).toEqual([["/logo.png"]])
    expect(dependentReads).toEqual(["logo.png"])
  })
  it("renders the open notes once when a great many files change", async () => {
    const { client, dependentReads, changed } = fakeClient()
    const engine = fakeEngine()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={client}
        engine={engine}
        pickVault={picks()}
      />,
    )
    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Work" }))
    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBeGreaterThan(0),
    )
    const workBefore = compileCount(engine, "Work.typ")

    const added = Array.from({ length: 1000 }, (_, index) => `${index}.png`)
    await changed({ added, removed: [], changed: [] })

    await waitFor(() =>
      expect(compileCount(engine, "Work.typ")).toBe(workBefore + 1),
    )
    expect(engine.invalidated).toEqual([added.map((path) => `/${path}`)])
    expect(dependentReads).toEqual([])
  })
})
