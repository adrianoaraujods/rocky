import type { Client, TreeNode, WorkspaceSettings } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

// CodeMirror measures text through Range, whose geometry jsdom does not
// implement. A single rectangle is enough for this editor interaction.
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
  throw new Error("not used by this test")
}

function fakeClient(opened: string[]): Client {
  const notes: Record<string, string> = {
    "Home.typ": '#link("report.pdf")[report]\n',
  }
  const children: TreeNode[] = [
    {
      name: "Home.typ",
      path: "Home.typ",
      kind: "note",
      children: [],
    },
    {
      name: "report.pdf",
      path: "report.pdf",
      kind: "file",
      children: [],
    },
  ]
  return {
    async openVault() {},
    async tree() {
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote(path) {
      return notes[path] ?? ""
    },
    async writeNote() {},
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
    async resolveLink(_from, target) {
      return target === "report.pdf"
        ? { status: "resolved", path: "report.pdf", heading: null }
        : { status: "missing", heading: null }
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
    listNotes: async () => [],
    async readProperties() {
      return { properties: [], title: null, header: null, error: null }
    },
    async openFile(path) {
      opened.push(path)
    },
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
    writeProperties: unused,
    trash: unused,
    addClone: unused,
    removeClone: unused,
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
}

function fakeEngine(): Engine {
  return {
    async compile(input) {
      return {
        frames: [
          {
            from: 0,
            to: input.text.length,
            hash: 1,
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 20"><a href="report.pdf"><text>report</text></a></svg>',
            width: 400,
            height: 20,
            xOffset: 0,
            yOffset: 0,
            textTop: 0,
          },
        ],
        defs: null,
        diagnostics: [],
      }
    },
    highlight: async () => [],
    prose: async () => [],
    complete: async () => null,
    hover: async () => null,
    configure: async () => {},
    invalidate: async () => [],
    dispose() {},
  }
}

describe("path links (issue #61)", () => {
  it("opens a resolved non-note file through the desktop client", async () => {
    const opened: string[] = []
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(opened)}
        engine={fakeEngine()}
        pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
      />,
    )
    await user.click(screen.getByRole("button", { name: "Open folder…" }))
    await user.click(await screen.findByRole("button", { name: "Home" }))
    const chip = await screen.findByRole("link", { name: "report.pdf" })
    await waitFor(() =>
      expect(chip.getAttribute("data-link-state")).toBe("resolved"),
    )

    await user.click(chip)

    await waitFor(() => expect(opened).toEqual(["report.pdf"]))
    expect(screen.queryByText(/is not a note/)).toBeNull()
  })
})
