import { EditorView } from "@codemirror/view"
import type {
  Client,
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
import { afterEach, describe, expect, it } from "vitest"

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
    markdown?: boolean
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
    async readProperties(text, markdown): Promise<NoteProperties> {
      if (!markdown || !text.startsWith("---\n")) {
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
    async writeProperties(text, properties, markdown) {
      propertyWrites.push({ text, properties, markdown })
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
    writeFileBytes: unused,
    createFolder: unused,
    rename: unused,
    moveTo: unused,
    createChildNote: unused,
    trash: unused,
    removeClone: unused,
    resolveLink: unused,
    search: unused,
    pendingText: async () => [],
    setText: async () => undefined,
    clearText: async () => undefined,
    backlinks: async () => [],
    usedBy: async () => [],
    dependents: async () => [],
    renameRewrites: unused,
    moveRewrites: unused,
    applyLinkRewrites: unused,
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
    expect(
      (screen.getByDisplayValue("Big Ideas") as HTMLInputElement).value,
    ).toBe("Big Ideas")
  })

  it("writes a property edit into the frontmatter, as Markdown", async () => {
    const { client, propertyWrites, files } = fakeClient()
    const user = userEvent.setup()
    render(<App client={client} pickVault={picks()} />)
    await openVault(user)
    await user.click(screen.getByRole("button", { name: "Ideas" }))
    const title = await screen.findByDisplayValue("Big Ideas")

    await user.clear(title)
    await user.type(title, "X{Enter}")

    await waitFor(() => expect(propertyWrites.length).toBeGreaterThan(0))
    expect(propertyWrites.every((write) => write.markdown === true)).toBe(true)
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
