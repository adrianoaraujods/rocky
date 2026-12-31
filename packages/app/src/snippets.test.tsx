// Added by Rocky (not from Typbase).
//
// Snippet injection, live workspace toggles and note classes (issue #72),
// through the public App UI and a real CodeMirror editor.

import type {
  Client,
  NoteProperties,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import type { Engine } from "@rocky/engine"
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

const initialSettings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: ["accent.css"],
  enabledPlugins: ["image"],
}

const snippets = [
  {
    name: "accent.css",
    css: "body { background-color: rgb(255, 0, 0); }",
  },
  { name: "wide.css", css: ".wide { max-width: none; }" },
]

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

function fakeClient(): { client: Client; saved: WorkspaceSettings[] } {
  let settings = initialSettings
  const saved: WorkspaceSettings[] = []
  const client: Client = {
    async openVault() {},
    async tree() {
      const children: TreeNode[] = [
        { name: "Ideas.typ", path: "Ideas.typ", kind: "note", children: [] },
      ]
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote() {
      return "/*---\ncssclasses: [research, wide]\n---*/\n= Ideas\n"
    },
    async writeNote() {},
    async hasSettings() {
      return true
    },
    async readSettings() {
      return settings
    },
    async writeSettings(changed) {
      saved.push(changed)
      settings = changed
    },
    async listSnippets() {
      return snippets
    },
    async readLayout() {
      return null
    },
    async writeLayout() {},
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
    listNotes: async () => [],
    async readProperties(): Promise<NoteProperties> {
      return {
        properties: [{ key: "cssclasses", value: ["research", "wide"] }],
        title: null,
        header: { from: 0, to: 38 },
        error: null,
      }
    },
    async recentVaults() {
      return []
    },
    writeProperties: unused,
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
    trash: unused,
    addClone: unused,
    removeClone: unused,
    trashed: unused,
    restore: unused,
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
  return { client, saved }
}

function fakeEngine(): Engine {
  return {
    compile: async () => ({ frames: [], defs: null, diagnostics: [] }),
    highlight: async () => [],
    prose: async () => [],
    complete: async () => null,
    hover: async () => null,
    configure: async () => {},
    invalidate: async () => [],
    dispose() {},
  }
}

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

afterEach(() => {
  cleanup()
  document.head
    .querySelectorAll("[data-app-styles]")
    .forEach((el) => el.remove())
})

describe("vault CSS snippets and note classes", () => {
  it("injects enabled snippets after app CSS and applies toggles live", async () => {
    const appStyles = document.createElement("link")
    appStyles.rel = "stylesheet"
    appStyles.dataset.appStyles = ""
    document.head.append(appStyles)
    const { client, saved } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)

    const injected = await waitFor(() => {
      const style = document.head.querySelector(
        'style[data-rocky-snippet="accent.css"]',
      )
      expect(style).not.toBeNull()
      return style as HTMLStyleElement
    })
    expect(injected.textContent).toBe(snippets[0].css)
    expect(appStyles.compareDocumentPosition(injected)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(
      document.head.querySelector('style[data-rocky-snippet="wide.css"]'),
    ).toBeNull()

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    const dialog = await screen.findByRole("dialog", {
      name: "Workspace settings",
    })
    const toggle = within(dialog).getByLabelText("accent.css")
    expect((toggle as HTMLInputElement).checked).toBe(true)
    await user.click(toggle)
    await waitFor(() =>
      expect(
        document.head.querySelector('style[data-rocky-snippet="accent.css"]'),
      ).toBeNull(),
    )
    expect(saved.at(-1)?.snippets).toEqual([])

    await user.click(within(dialog).getByLabelText("accent.css"))
    await waitFor(() =>
      expect(
        document.head.querySelector('style[data-rocky-snippet="accent.css"]'),
      ).not.toBeNull(),
    )
    expect(saved.at(-1)?.snippets).toEqual(["accent.css"])
  })

  it("applies the note's cssclasses to its note view only", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} engine={fakeEngine()} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))
    const note = await screen.findByRole("article", { name: "Ideas" })
    await waitFor(() => {
      expect(note.classList.contains("research")).toBe(true)
      expect(note.classList.contains("wide")).toBe(true)
    })

    await user.click(screen.getByRole("button", { name: "Close Ideas" }))
    expect(screen.queryByRole("article", { name: "Ideas" })).toBeNull()
  })
})
