import { EditorView } from "@codemirror/view"
import type {
  Client,
  SelectedFilesHost,
  NoteProperties,
  Property,
  Trash,
  TreeNode,
  VaultRef,
  WorkspaceSettings,
} from "@rocky/client"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./index.ts"

afterEach(cleanup)

const settings: WorkspaceSettings = {
  ignore: [],
  noteNameCollisions: "warn",
  linkTarget: "shortest",
  doubleBracket: false,
  snippets: [],
  enabledPlugins: ["image", "code", "markdown"],
  "markdown.links": "wikilink",
}

const trashed: Trash = { system: false, entries: [] }

async function unused(): Promise<never> {
  throw new Error("not used by these tests")
}

const NOTE = "---\ntitle: Big Ideas\ntags: [a]\n---\n# Ideas\n"

/** A vault of a Markdown note and a Typst note. */
function fakeClient(current: WorkspaceSettings = settings) {
  const files: Record<string, string> = {
    "Ideas.md": NOTE,
    "Plan.typ": "= Plan\n",
    "My Plan.md": "# My Plan\n",
  }
  const writes: { path: string; text: string }[] = []
  const propertyWrites: {
    text: string
    properties: Property[]
    documentType?: string
  }[] = []
  const linkTargets: { from: string; path: string }[] = []
  const client: Client = {
    async openVault() {},
    async tree() {
      const children: TreeNode[] = Object.keys(files).map((path) => ({
        name: path,
        path,
        kind: "note",
        children: [],
      }))
      return { name: "", path: "", kind: "folder", children }
    },
    async readNote(path) {
      return files[path] ?? ""
    },
    async writeNote(path, text) {
      files[path] = text
    },
    async readFile(path) {
      const text = files[path]
      return text === undefined ? null : new TextEncoder().encode(text)
    },
    async listPlugins() {
      return []
    },
    async readPluginFile() {
      return null
    },
    async writeFile(path, text) {
      files[path] = text
      writes.push({ path, text })
    },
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
      current = next
    },
    async listSnippets() {
      return []
    },
    async trashed() {
      return trashed
    },
    async restore(path) {
      return path
    },
    listProperties: async () => [],
    propertyTypes: async () => [],
    setPropertyType: async () => {},
    setPropertyHidden: async () => {},
    newNoteTemplate: async () => null,
    folderSettings: async () => ({
      settings: { templates: {} },
      inherited: {},
      items: [],
    }),
    changeFolderSettings: async () => {},
    listNotes: async () => [],
    async readProperties(text, documentType): Promise<NoteProperties> {
      if (documentType !== "markdown" || !text.startsWith("---\n")) {
        return { properties: [], title: null, header: null, error: null }
      }
      return {
        properties: [
          { key: "title", value: "Big Ideas" },
          { key: "tags", value: ["a"] },
        ],
        title: "Big Ideas",
        header: { from: 0, to: 34 },
        error: null,
      }
    },
    async writeProperties(text, properties, documentType) {
      propertyWrites.push({ text, properties, documentType })
      return `---\ntitle: ${String(properties[0]?.value)}\n---\n${text.slice(text.indexOf("# "))}`
    },
    async linkTarget(from, path) {
      linkTargets.push({ from, path })
      return path.replace(/\.md$/, "")
    },
    async noteHeadings() {
      return []
    },
    readLayout: async () => null,
    writeLayout: unused,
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
    resolveLink: unused,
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
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
    drawingConversion: unused,
    convertDrawing: unused,
    dispose() {},
  }
  return { client, files, writes, propertyWrites, linkTargets }
}

function picks(): () => Promise<VaultRef> {
  return async () => ({ kind: "folder", path: "/home/me/Notes" })
}

async function openVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Open folder…" }))
  expect(await screen.findByRole("heading", { name: "Notes" })).toBeTruthy()
}

function editorViews(): EditorView[] {
  return [...document.querySelectorAll<HTMLElement>(".cm-editor")].flatMap(
    (dom) => EditorView.findFromDOM(dom) ?? [],
  )
}

async function editorText(): Promise<string> {
  await waitFor(() => expect(editorViews()).toHaveLength(1))
  return editorViews()[0].state.doc.toString()
}

/**
 * Opens Ideas.md on a phone's width. Its text arrives when the returned
 * function runs.
 */
async function openSlowly() {
  const narrows = new Set<(event: { matches: boolean }) => void>()
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    addEventListener(_type: string, run: () => void) {
      if (query === "(max-width: 640px)") narrows.add(run)
    },
    removeEventListener() {},
  }))
  const { client } = fakeClient()
  const { readFile } = client
  let held: (() => void)[] | undefined = []
  client.readFile = async (path) => {
    if (path.endsWith(".md"))
      await new Promise<void>((go) => (held ? held.push(go) : go()))
    return readFile(path)
  }
  const user = userEvent.setup()
  render(<App client={client} pickVault={picks()} />)
  await openVault(user)
  await user.click(screen.getByRole("button", { name: "Ideas" }))
  act(() => {
    for (const narrow of narrows) narrow({ matches: true })
  })
  return {
    user,
    arrive() {
      for (const go of held ?? []) go()
      held = undefined
    },
  }
}

describe("Markdown notes in the app (ADR-0031)", () => {
  it("opens a Markdown note in the code editor and saves edits to the file", async () => {
    const { client, writes } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))

    expect(screen.getByRole("tab", { name: "Ideas.md" })).toBeTruthy()
    await waitFor(async () => expect(await editorText()).toBe(NOTE))
    act(() => {
      editorViews()[0].dispatch({
        changes: { from: NOTE.length, insert: "more\n" },
      })
    })
    await waitFor(
      () =>
        expect(writes).toEqual([{ path: "Ideas.md", text: `${NOTE}more\n` }]),
      { timeout: 2000 },
    )
  })

  it("shows the frontmatter in the properties panel", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Ideas" }))

    const panel = await screen.findByRole("region", { name: "Properties" })
    expect(panel.textContent).toContain("title")
    const title = screen.getByRole<HTMLInputElement>("combobox", {
      name: "title",
    })
    expect(title.value).toBe("Big Ideas")
  })

  it("writes a property edit into the frontmatter, as Markdown", async () => {
    const { client, propertyWrites, files } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    const title = await screen.findByRole("combobox", { name: "title" })

    await user.clear(title)
    await user.type(title, "X{Enter}")

    await waitFor(() => expect(propertyWrites.length).toBeGreaterThan(0))
    expect(
      propertyWrites.every((write) => write.documentType === "markdown"),
    ).toBe(true)
    await waitFor(async () => expect(await editorText()).toContain("title: X"))
    await waitFor(() => expect(files["Ideas.md"]).toContain("title: X"), {
      timeout: 2000,
    })
  })

  it("Ctrl+K writes a wikilink by default, with the selection as its text", async () => {
    const { client, files, linkTargets } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await editorText()
    const view = editorViews()[0]
    view.focus()
    act(() => {
      view.dispatch({
        selection: { anchor: NOTE.lastIndexOf("Ideas"), head: NOTE.length - 1 },
      })
    })

    await user.keyboard("{Control>}k{/Control}")
    const picker = await screen.findByRole("dialog", { name: "Link to a file" })
    await user.click(
      await within(picker).findByRole("button", { name: /My Plan/ }),
    )

    await waitFor(() =>
      expect(view.state.doc.toString()).toContain("[[My Plan|Ideas]]"),
    )
    expect(linkTargets).toEqual([{ from: "Ideas.md", path: "My Plan.md" }])
    await waitFor(
      () => expect(files["Ideas.md"]).toContain("[[My Plan|Ideas]]"),
      {
        timeout: 2000,
      },
    )
  })

  describe("while the note is still being read", () => {
    afterEach(() => vi.unstubAllGlobals())

    it("Insert link opens the picker once the editor is there", async () => {
      const { user, arrive } = await openSlowly()

      await user.click(screen.getByRole("button", { name: "Insert link" }))
      expect(editorViews()).toHaveLength(0)
      arrive()

      expect(
        await screen.findByRole("dialog", { name: "Link to a file" }),
      ).toBeTruthy()
    })

    it("Insert link is forgotten when another tab is shown first", async () => {
      const { user, arrive } = await openSlowly()

      await user.click(screen.getByRole("button", { name: "Insert link" }))
      await user.click(screen.getByRole("button", { name: "Open sidebar" }))
      await user.click(screen.getByRole("button", { name: "My Plan" }))
      await user.click(screen.getByRole("button", { name: "Open sidebar" }))
      await user.click(screen.getByRole("button", { name: "Ideas" }))
      arrive()

      await waitFor(() => expect(editorViews()).toHaveLength(1))
      expect(
        screen.queryByRole("dialog", { name: "Link to a file" }),
      ).toBeNull()
    })

    it("Insert table waits for the editor", async () => {
      const { user, arrive } = await openSlowly()
      const button = screen.getByRole<HTMLButtonElement>("button", {
        name: "Insert table",
      })

      expect(button.disabled).toBe(true)
      arrive()

      await waitFor(() => expect(button.disabled).toBe(false))
      await user.click(button)
      expect(editorViews()[0].state.doc.toString()).toContain("| --- |")
    })
  })

  it("Ctrl+K writes a Markdown link when the workspace setting asks for it", async () => {
    const { client } = fakeClient({ ...settings, "markdown.links": "markdown" })
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await editorText()
    const view = editorViews()[0]
    view.focus()
    act(() => view.dispatch({ selection: { anchor: NOTE.length } }))

    await user.keyboard("{Control>}k{/Control}")
    const picker = await screen.findByRole("dialog", { name: "Link to a file" })
    await user.click(
      await within(picker).findByRole("button", { name: /My Plan/ }),
    )

    await waitFor(() =>
      expect(view.state.doc.toString()).toContain("[My Plan](My%20Plan)"),
    )
  })

  it("opens the picker on double brackets in a Markdown note when enabled", async () => {
    const { client } = fakeClient({ ...settings, doubleBracket: true })
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await editorText()
    const view = editorViews()[0]
    view.focus()
    act(() => view.dispatch({ selection: { anchor: NOTE.length } }))
    act(() => {
      const at = view.state.selection.main.from
      for (const handler of view.state.facet(EditorView.inputHandler)) {
        if (
          handler(view, at, at, "[[", () => {
            throw new Error("unexpected insert")
          })
        )
          break
      }
    })
    expect(
      await screen.findByRole("dialog", { name: "Link to a file" }),
    ).toBeTruthy()
  })

  it("shows the syntax at the caret when one click focuses the editor and places it", async () => {
    const { client } = fakeClient({ ...settings, doubleBracket: true })
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    await editorText()
    const view = editorViews()[0]
    expect(view.contentDOM.textContent).not.toContain("# Ideas")

    // As CodeMirror's mousedown does, both in one go.
    act(() => {
      view.focus()
      view.dispatch({ selection: { anchor: NOTE.length - 2 } })
    })
    await waitFor(() =>
      expect(view.contentDOM.textContent).toContain("# Ideas"),
    )
  })

  it("the Markdown plugin is a switch in the plugins tab and the link syntax a workspace setting", async () => {
    const { client } = fakeClient({
      ...settings,
      enabledPlugins: ["image", "code"],
    })
    const saved: WorkspaceSettings[] = []
    const write = client.writeSettings
    client.writeSettings = async (next) => {
      saved.push(next)
      await write(next)
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)

    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))
    const toggle = screen.getByRole("switch", { name: "Markdown notes" })
    expect((toggle as HTMLInputElement).checked).toBe(false)
    await user.click(toggle)
    await user.click(await screen.findByRole("tab", { name: "General" }))
    await user.click(
      await screen.findByLabelText("Markdown links, [text](Note.md)"),
    )

    await waitFor(() =>
      expect(saved.at(-1)).toMatchObject({
        enabledPlugins: ["image", "code", "markdown"],
        "markdown.links": "markdown",
      }),
    )
  })

  it("reads the tree again once the plugin switch has been written, so .md files turn into notes", async () => {
    const { client } = fakeClient({
      ...settings,
      enabledPlugins: ["image", "code"],
    })
    const calls: string[] = []
    const { tree, writeSettings } = client
    client.tree = async () => {
      calls.push("tree")
      return tree()
    }
    client.writeSettings = async (next) => {
      calls.push("write")
      await writeSettings(next)
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Workspace settings" }))
    await user.click(await screen.findByRole("tab", { name: "Plugins" }))
    calls.length = 0

    await user.click(screen.getByRole("switch", { name: "Markdown notes" }))

    await waitFor(() => expect(calls.at(-1)).toBe("tree"))
    expect(calls.indexOf("write")).toBeLessThan(calls.lastIndexOf("tree"))
  })
})

async function selectFile(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard("{Control>}p{/Control}")
  const palette = await screen.findByRole("dialog", {
    name: "Command palette",
  })
  await user.click(within(palette).getByRole("button", { name: "Open file…" }))
}

describe("selected files", () => {
  it("opens selected Markdown with live preview and saves to its handle", async () => {
    const { client } = fakeClient()
    const selected = {
      pick: vi.fn<SelectedFilesHost["pick"]>(async () => ({
        id: "handle",
        name: "Outside.md",
      })),
      open: vi.fn<SelectedFilesHost["open"]>(async () => {}),
      read: vi.fn<SelectedFilesHost["read"]>(async () =>
        new TextEncoder().encode("# Outside heading\n"),
      ),
      write: vi.fn<SelectedFilesHost["write"]>(
        async (_id: string, _bytes: Uint8Array) => {},
      ),
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} selectedFiles={selected} />)
    await openVault(user)
    await selectFile(user)
    expect(
      await screen.findByRole("tab", { name: "Outside.md (outside vault)" }),
    ).toBeTruthy()
    await waitFor(async () =>
      expect(await editorText()).toBe("# Outside heading\n"),
    )
    await waitFor(() =>
      expect(document.querySelector(".cm-editor")?.textContent).toContain(
        "Outside heading",
      ),
    )
    act(() =>
      editorViews()[0].dispatch({ changes: { from: 18, insert: "more" } }),
    )
    await waitFor(
      () =>
        expect(selected.write).toHaveBeenCalledWith(
          "handle",
          new TextEncoder().encode("# Outside heading\nmore"),
        ),
      { timeout: 2000 },
    )
    expect(selected.open).not.toHaveBeenCalled()
  })

  it("opens unrecognized files in the system app", async () => {
    const { client } = fakeClient()
    const selected = {
      pick: vi.fn<SelectedFilesHost["pick"]>(async () => ({
        id: "unknown",
        name: "file.xyzunknown",
      })),
      open: vi.fn<SelectedFilesHost["open"]>(async (_id: string) => {}),
      read: vi.fn<SelectedFilesHost["read"]>(async () => new Uint8Array()),
      write: vi.fn<SelectedFilesHost["write"]>(async () => {}),
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} selectedFiles={selected} />)
    await openVault(user)
    await selectFile(user)
    await waitFor(() => expect(selected.open).toHaveBeenCalledWith("unknown"))
    expect(selected.read).not.toHaveBeenCalled()
  })

  it("opens selected code in an editor and saves through the selected host", async () => {
    const { client } = fakeClient()
    const selected = {
      pick: vi.fn<SelectedFilesHost["pick"]>(async () => ({
        id: "code-handle",
        name: "script.js",
      })),
      open: vi.fn<SelectedFilesHost["open"]>(async () => {}),
      read: vi.fn<SelectedFilesHost["read"]>(async () =>
        new TextEncoder().encode("const x = 1"),
      ),
      write: vi.fn<SelectedFilesHost["write"]>(
        async (_id: string, _bytes: Uint8Array) => {},
      ),
    }
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} selectedFiles={selected} />)
    await openVault(user)
    await selectFile(user)
    expect(
      await screen.findByRole("tab", { name: "script.js (outside vault)" }),
    ).toBeTruthy()
    await waitFor(async () => expect(await editorText()).toBe("const x = 1"))
    act(() => editorViews()[0].dispatch({ changes: { from: 11, insert: ";" } }))
    await waitFor(
      () =>
        expect(selected.write).toHaveBeenCalledWith(
          "code-handle",
          new TextEncoder().encode("const x = 1;"),
        ),
      { timeout: 2000 },
    )
  })

  it("does not offer the selected-file command without platform support", async () => {
    const { client } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.keyboard("{Control>}p{/Control}")
    const palette = await screen.findByRole("dialog", {
      name: "Command palette",
    })
    const command = within(palette).queryByRole("button", {
      name: "Open file…",
    })
    expect(
      command === null ||
        command.hasAttribute("disabled") ||
        command.getAttribute("aria-disabled") === "true",
    ).toBe(true)
  })
})
