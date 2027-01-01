import type { Client, TreeNode, WorkspaceSettings } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"
import type { PdfDocument, PdfLoader } from "./pdf-document.ts"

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
  enabledPlugins: ["image", "pdf"],
}

async function unused(): Promise<never> {
  throw new Error("not used by this test")
}

type Spies = {
  pending: string[]
  texts: [string, string[]][]
  cleared: string[]
  saved: WorkspaceSettings[]
}

function fakeClient(
  spies: Spies,
  current: WorkspaceSettings = settings,
): Client {
  const opened: string[] = []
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
      return current
    },
    async writeSettings(next) {
      spies.saved.push(next)
      current = next
    },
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
    async pendingText() {
      return spies.pending
    },
    contentHash: async () => "hash",
    async setText(path, pages) {
      spies.texts.push([path, pages])
    },
    async clearText(documentType) {
      spies.cleared.push(documentType)
    },
    backlinks: unused,
    sheetBacklinks: async () => [],
    unreadLinks: async () => [],
    unreadable: async () => [],
    usedBy: unused,
    dependents: unused,
    async readFile(path) {
      return path === "report.pdf" ? new Uint8Array([37, 80, 68, 70]) : null
    },
    createFile: unused,
    copyFile: unused,
    createFromTemplate: unused,
    insertTemplate: unused,
    writeFile: unused,
    writeFileBytes: unused,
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

/** A two-page document whose pages say what they are. */
function fakeLoader() {
  return vi.fn<PdfLoader>(async () => {
    const document: PdfDocument = {
      pageCount: 2,
      async getPage(number) {
        return {
          size: { width: 600, height: 800 },
          getText: async () => `text of page ${number}`,
          render: () => ({ done: Promise.resolve(), cancel() {} }),
          renderText: () => ({ done: Promise.resolve(), cancel() {} }),
          release() {},
        }
      },
      getOutline: async () => [],
      destroy: async () => {},
    }
    return document
  })
}

function freshSpies(): Spies {
  return { pending: ["report.pdf"], texts: [], cleared: [], saved: [] }
}

const pick = async () => ({ kind: "folder" as const, path: "/home/me/Notes" })

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
}

describe("opt-in PDF text in search (issue #94)", () => {
  it("extracts the text of pending PDFs into the index while the setting is on", async () => {
    const seen = freshSpies()
    const load = fakeLoader()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(seen, { ...settings, "pdf.indexText": true })}
        engine={fakeEngine()}
        pdfLoader={load}
        pickVault={pick}
      />,
    )
    await openVault(user)

    await waitFor(() =>
      expect(seen.texts).toEqual([
        ["report.pdf", ["text of page 1", "text of page 2"]],
      ]),
    )
    expect(seen.cleared).toEqual([])
  })

  it("does nothing for PDFs by default, and drops any text a vault still holds", async () => {
    const seen = freshSpies()
    const load = fakeLoader()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(seen)}
        engine={fakeEngine()}
        pdfLoader={load}
        pickVault={pick}
      />,
    )
    await openVault(user)

    await waitFor(() => expect(seen.cleared).toEqual(["pdf"]))
    expect(load).not.toHaveBeenCalled()
    expect(seen.texts).toEqual([])
  })

  it("keeps no text while the PDF plugin itself is off", async () => {
    const seen = freshSpies()
    const load = fakeLoader()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(seen, {
          ...settings,
          enabledPlugins: ["image"],
          "pdf.indexText": true,
        })}
        engine={fakeEngine()}
        pdfLoader={load}
        pickVault={pick}
      />,
    )
    await openVault(user)

    await waitFor(() => expect(seen.cleared).toEqual(["pdf"]))
    expect(load).not.toHaveBeenCalled()
  })

  it("is a setting of the PDF plugin: turning it on indexes, turning it off clears", async () => {
    const seen = freshSpies()
    const load = fakeLoader()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(seen)}
        engine={fakeEngine()}
        pdfLoader={load}
        pickVault={pick}
      />,
    )
    await openVault(user)
    await user.click(
      await screen.findByRole("button", { name: "Workspace settings" }),
    )
    const toggle = await screen.findByLabelText("Include PDF text in search")
    expect((toggle as HTMLInputElement).checked).toBe(false)

    await user.click(toggle)

    await waitFor(() =>
      expect(seen.saved.at(-1)).toMatchObject({ "pdf.indexText": true }),
    )
    await waitFor(() => expect(seen.texts.length).toBe(1))
    seen.cleared.length = 0

    await user.click(toggle)

    await waitFor(() =>
      expect(seen.saved.at(-1)).toMatchObject({ "pdf.indexText": false }),
    )
    await waitFor(() => expect(seen.cleared).toEqual(["pdf"]))
  })
})
