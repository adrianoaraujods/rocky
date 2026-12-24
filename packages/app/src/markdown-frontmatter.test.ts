/**
 * Hidden frontmatter (ADR-0031) on a real CodeMirror view: what live preview
 * shows, and that the caret and typed edits stay out of what it does not.
 */
import {
  copyLineUp,
  cursorCharLeft,
  cursorDocStart,
  deleteCharBackward,
  history,
  insertNewlineAndIndent,
  moveLineUp,
  selectAll,
  undo,
} from "@codemirror/commands"
import { Compartment, EditorState } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import type { MarkdownPreviewHost } from "./markdown-preview.ts"
import { obsidianMd } from "codemirror-obsidian-md/editor"
import { afterEach, describe, expect, it } from "vitest"

import { external } from "./text-change.ts"
import {
  frontmatterPanel,
  hideFrontmatter,
  panelShows,
  setFrontmatterInPanel,
} from "./markdown-frontmatter.ts"
import { parseMarkdownPreview } from "./markdown-parse.ts"
import { markdownPreview } from "./markdown-preview.ts"

const host: MarkdownPreviewHost = {
  client: {
    readFile: async () => null,
    resolveLink: async () => ({ status: "missing", heading: null }),
  },
  follow() {},
  openWeb: () => false,
}

const views: EditorView[] = []
afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.remove()
    view.destroy()
  }
})

function editor(doc: string) {
  const mode = new Compartment()
  const live = [markdownPreview(host, ["N.md"]), hideFrontmatter]
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement("div")),
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        obsidianMd(doc, { parser: parseMarkdownPreview }),
        frontmatterPanel,
        mode.of(live),
      ],
    }),
  })
  views.push(view)
  return {
    view,
    text: () => view.state.doc.toString(),
    shown: () => view.contentDOM.textContent ?? "",
    source: () => view.dispatch({ effects: mode.reconfigure([]) }),
    live: () => view.dispatch({ effects: mode.reconfigure(live) }),
  }
}

/** Focus reaches the editor's state a moment after the DOM. */
async function focus(view: EditorView) {
  view.focus()
  await new Promise((resolve) => setTimeout(resolve, 30))
}

function type(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text), {
    userEvent: "input.type",
  })
}

const HEADER = "---\ntitle: Ideas\n---\n"
const NOTE = `${HEADER}First line\n\n---\n\nLast line\n`

describe("frontmatter in live preview", () => {
  it.each([
    ["LF", NOTE],
    ["CRLF", NOTE.replaceAll("\n", "\r\n")],
    ["a closing `...`", NOTE.replace("Ideas\n---", "Ideas\n...")],
    [
      "trailing spaces",
      NOTE.replace("---\ntitle: Ideas\n---", "---  \ntitle: Ideas\n--- \t"),
    ],
    ["blank lines inside", NOTE.replace("Ideas\n", "Ideas\n\n")],
    ["nothing in it", NOTE.replace("title: Ideas\n", "")],
    ["left with comments", NOTE.replace("title: Ideas", "# My title\n{}")],
  ])("is hidden and kept whole: %s", async (_name, doc) => {
    const { view, text, shown } = editor(doc)
    const start = doc.indexOf("First")

    expect(shown()).not.toContain("title")
    expect(shown().startsWith("First line")).toBe(true)
    await focus(view)
    for (const command of [
      cursorDocStart,
      cursorCharLeft,
      deleteCharBackward,
    ]) {
      command(view)
      expect(view.state.selection.main.head).toBe(start)
    }
    moveLineUp(view)
    expect(text()).toBe(doc)
    type(view, "x")
    expect(text()).toBe(doc.replace("First", "xFirst"))
    undo(view)
    expect(text()).toBe(doc)
    selectAll(view)
    expect(view.state.sliceDoc(view.state.selection.main.from)).toBe(
      doc.slice(start),
    )
    deleteCharBackward(view)
    expect(text()).toBe(doc.slice(0, start))
  })

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ])(
    "starts the body on a new line after a note of only frontmatter: %s",
    async (_name, eol) => {
      const doc = `---${eol}title: Ideas${eol}---`
      const { view, text, shown } = editor(doc)
      expect(shown()).toBe("")
      await focus(view)
      deleteCharBackward(view)
      expect(text()).toBe(doc)
      type(view, "x")
      type(view, "y")
      expect(text()).toBe(`${doc}${eol}xy`)
      expect(shown()).toBe("xy")
      undo(view)
      expect(text()).toBe(doc)
      copyLineUp(view)
      expect(text()).toBe(doc)
      insertNewlineAndIndent(view)
      expect(text()).toBe(`${doc}${eol}\n`)
    },
  )

  it("leaves a rule and frontmatter that is never closed in the text", () => {
    expect(editor("Text\n\n---\n\ntitle: no\n\n---\n").shown()).toContain(
      "title: no",
    )
    expect(editor("---\ntitle: open\n").shown()).toContain("title: open")
  })

  it("is not a heading between two rules, which can be reached and edited", async () => {
    const doc = "---\n# Ideas\n---\nBody\n"
    const { view, text, shown } = editor(doc)
    expect(shown()).toBe("IdeasBody")
    await focus(view)
    view.dispatch({ selection: { anchor: doc.indexOf("Ideas") } })
    type(view, "My ")
    expect(text()).toBe(doc.replace("Ideas", "My Ideas"))
    expect(shown()).toContain("# My Ideas")
  })

  it("is shown while the panel cannot read it, and hidden once it can and the caret has left", async () => {
    const doc = "---\ntags: [a\n---\nBody\n"
    const { view, shown } = editor(doc)
    setFrontmatterInPanel(view, false)
    expect(shown()).toContain("tags: [a")

    await focus(view)
    view.dispatch({ selection: { anchor: doc.indexOf("\n---") } })
    type(view, "]")
    setFrontmatterInPanel(view, true)
    expect(shown()).toContain("tags: [a]")
    view.dispatch({ selection: { anchor: view.state.doc.length } })
    expect(shown()).not.toContain("tags")
  })

  it("stays while it is typed, and is hidden when the editor loses focus", async () => {
    const { view, shown } = editor("")
    await focus(view)
    for (const key of HEADER.trimEnd()) type(view, key)
    expect(shown()).toContain("title: Ideas")
    view.contentDOM.blur()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(shown()).toBe("")
  })

  it("follows a change from outside, with the caret in the body", async () => {
    const { view, shown } = editor("---\ntitle: [\n---\n")
    setFrontmatterInPanel(view, false)
    await focus(view)
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: NOTE },
      annotations: external.of(true),
    })
    setFrontmatterInPanel(view, true)
    expect(shown()).not.toContain("title")
    expect(view.state.selection.main.head).toBeGreaterThanOrEqual(HEADER.length)
  })

  it("is whole text in source mode, and going back takes the caret out", () => {
    const { view, shown, source, live } = editor(NOTE)
    source()
    expect(shown()).toContain("title: Ideas")
    view.dispatch({ selection: { anchor: 6 } })
    expect(view.state.selection.main.head).toBe(6)
    type(view, "x")
    live()
    expect(shown()).not.toContain("title")
    expect(view.state.selection.main.head).toBe(HEADER.length + 1)
    undo(view)
    expect(view.state.doc.toString()).toBe(NOTE)
    expect(view.state.selection.main.head).toBeGreaterThanOrEqual(HEADER.length)
  })
})

describe("panelShows", () => {
  const read = {
    properties: [],
    title: null,
    header: { from: 0, to: 9 },
    error: null,
  }
  it("is false only for what cannot be read", () => {
    const error = { message: "bad", from: 0, to: 1 }
    const properties = [{ key: "a", value: 1 }]
    expect(panelShows({ ...read, header: null })).toBe(true)
    // Nothing in it, or only comments.
    expect(panelShows(read)).toBe(true)
    expect(panelShows({ ...read, properties })).toBe(true)
    expect(panelShows({ ...read, properties, error })).toBe(true)
    expect(panelShows({ ...read, error })).toBe(false)
  })
})
