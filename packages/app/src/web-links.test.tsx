import type {
  Client,
  TreeNode,
  WebPageHost,
  WebPageOptions,
  WorkspaceSettings,
} from "@rocky/client"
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
  enabledPlugins: ["image", "web-page"],
}

async function unused(): Promise<never> {
  throw new Error("not used by this test")
}

function fakeClient(enabled: string[]): Client {
  const notes: Record<string, string> = {
    "Home.typ": '#link("https://example.com/docs")[docs]\n',
  }
  const children: TreeNode[] = [
    {
      name: "Home.typ",
      path: "Home.typ",
      kind: "note",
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
      return { ...settings, enabledPlugins: enabled }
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
    async resolveLink() {
      return { status: "missing", heading: null }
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
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 20"><a href="https://example.com/docs"><text>docs</text></a></svg>',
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

function fakeHost() {
  const opened: WebPageOptions[] = []
  const host: WebPageHost = {
    async open(options) {
      opened.push(options)
      return {
        setBounds: async () => {},
        setVisible: async () => {},
        navigate: async () => {},
        back: async () => {},
        forward: async () => {},
        reload: async () => {},
        close: async () => {},
      }
    },
  }
  return { host, opened }
}

async function openHome(enabled: string[]) {
  const { host, opened } = fakeHost()
  const external: string[] = []
  const user = userEvent.setup()
  render(
    <App
      initialTheme="light"
      client={fakeClient(enabled)}
      engine={fakeEngine()}
      platform="desktop"
      webPages={host}
      openExternal={(url) => {
        external.push(url)
      }}
      pickVault={async () => ({ kind: "folder", path: "/home/me/Notes" })}
    />,
  )
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  await user.click(await screen.findByRole("button", { name: "Home" }))
  const link = await waitFor(() => {
    const found = document.querySelector<Element>('a[href^="https://"]')
    if (!found) throw new Error("the frame has not rendered yet")
    return found
  })
  return { user, link, opened, external }
}

describe("web links in notes (issue #101)", () => {
  it("opens an https link in a Rocky tab while the plugin is on", async () => {
    const { user, link, opened, external } = await openHome([
      "image",
      "web-page",
    ])

    await user.click(link)

    await waitFor(() => expect(opened).toHaveLength(1))
    expect(opened[0].url).toBe("https://example.com/docs")
    expect(await screen.findByRole("tab", { name: "example.com" })).toBeTruthy()
    expect(external).toEqual([])
  })

  it("opens the system browser on Ctrl+click and Shift+click, with no tab", async () => {
    const { user, link, opened, external } = await openHome([
      "image",
      "web-page",
    ])

    await user.keyboard("{Control>}")
    await user.click(link)
    await user.keyboard("{/Control}{Shift>}")
    await user.click(link)
    await user.keyboard("{/Shift}")

    expect(external).toEqual([
      "https://example.com/docs",
      "https://example.com/docs",
    ])
    expect(opened).toHaveLength(0)
    expect(screen.queryByRole("tab", { name: "example.com" })).toBeNull()
  })

  it("leaves the link alone while the plugin is off", async () => {
    const { user, link, opened, external } = await openHome(["image"])

    await user.click(link)

    expect(opened).toHaveLength(0)
    expect(external).toEqual([])
  })
})
