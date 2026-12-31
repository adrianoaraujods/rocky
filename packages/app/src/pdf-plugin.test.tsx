import type { Client, TreeNode, WorkspaceSettings } from "@rocky/client"
import type { Engine } from "@rocky/engine"
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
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

function fakeClient(
  opened: string[],
  enabledPlugins = settings.enabledPlugins,
): Client {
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
      return { ...settings, enabledPlugins }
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
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    writeProperties: unused,
    trash: unused,
    addClone: unused,
    removeClone: unused,
    linkTarget: unused,
    noteHeadings: async () => [{ text: "Welcome", offset: 0, label: null }],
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

/** A one-page document whose text layer says what it was opened from. */
function fakeLoader() {
  const load = vi.fn<PdfLoader>(async (bytes) => {
    const document: PdfDocument = {
      pageCount: 1,
      async getPage() {
        return {
          size: { width: 600, height: 800 },
          getText: async () => "",
          render: () => ({ done: Promise.resolve(), cancel() {} }),
          renderText(layer) {
            const span = layer.ownerDocument.createElement("span")
            span.textContent = `PDF of ${bytes.length} bytes`
            layer.replaceChildren(span)
            return { done: Promise.resolve(), cancel() {} }
          },
          release() {},
        }
      },
      getOutline: async () => [
        { title: "Abstract", depth: 0, target: { page: 1, part: 0 } },
      ],
      destroy: async () => {},
    }
    return document
  })
  return load
}

async function openHome(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  await user.click(await screen.findByRole("button", { name: "Home" }))
}

describe("the PDF plugin in the app (issue #93)", () => {
  it("shows a PDF's outline in the Outline tool, and never a note's with it", async () => {
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient([])}
        engine={fakeEngine()}
        pdfLoader={fakeLoader()}
        pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
      />,
    )
    await openHome(user)
    const tool = async (name: string) => {
      const rail = screen.getByRole("tablist", { name: "Tools" })
      await user.click(within(rail).getByRole("tab", { name }))
    }
    await tool("Outline")
    const outline = screen.getByRole("region", { name: "Outline" })
    expect(await within(outline).findByText("Welcome")).toBeTruthy()

    await tool("Files")
    await user.click(screen.getByRole("button", { name: "report.pdf" }))
    await tool("Outline")
    expect(await screen.findByRole("button", { name: "Abstract" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Welcome" })).toBeNull()

    await tool("Files")
    await user.click(screen.getByRole("button", { name: "Home" }))
    await tool("Outline")
    expect(await screen.findByRole("button", { name: "Welcome" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Abstract" })).toBeNull()
  })

  it("opens a PDF from the file tree in a PDF tab", async () => {
    const opened: string[] = []
    const load = fakeLoader()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(opened)}
        engine={fakeEngine()}
        pdfLoader={load}
        pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
      />,
    )
    await user.click(screen.getByRole("button", { name: "Open folder…" }))

    await user.click(await screen.findByRole("button", { name: "report.pdf" }))

    expect(await screen.findByRole("tab", { name: "report.pdf" })).toBeTruthy()
    expect(await screen.findByText("PDF of 4 bytes")).toBeTruthy()
    expect(opened).toEqual([])
  })

  it("opens a path link to a PDF in Rocky, not in the system app", async () => {
    const opened: string[] = []
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(opened)}
        engine={fakeEngine()}
        pdfLoader={fakeLoader()}
        pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
      />,
    )
    await openHome(user)
    const chip = await screen.findByRole("link", { name: "report.pdf" })
    await waitFor(() =>
      expect(chip.getAttribute("data-link-state")).toBe("resolved"),
    )

    await user.click(chip)

    expect(await screen.findByText("PDF of 4 bytes")).toBeTruthy()
    expect(opened).toEqual([])
  })

  it("leaves PDFs to the system app on desktop while the plugin is off", async () => {
    const opened: string[] = []
    const load = fakeLoader()
    const user = userEvent.setup()
    render(
      <App
        initialTheme="light"
        client={fakeClient(opened, ["image"])}
        engine={fakeEngine()}
        pdfLoader={load}
        pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
      />,
    )
    await openHome(user)
    const chip = await screen.findByRole("link", { name: "report.pdf" })
    await waitFor(() =>
      expect(chip.getAttribute("data-link-state")).toBe("resolved"),
    )

    await user.click(chip)

    await waitFor(() => expect(opened).toEqual(["report.pdf"]))
    expect(load).not.toHaveBeenCalled()
    expect(screen.queryByRole("tab", { name: "report.pdf" })).toBeNull()
  })
})
