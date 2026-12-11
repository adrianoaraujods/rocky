/**
 * Linking by drag and paste (issue #64, ADR-0021): dropping a tree item
 * (`text/rocky-path`) asks the host for the link and inserts it where the
 * item was dropped; pasting an http(s) URL over a selection wraps it. Both
 * are driven on a real CodeMirror view with synthetic DOM events, the way
 * the browser's would arrive — jsdom has no constructors for drag or
 * clipboard events, so the event carries the shape they have.
 */
import { EditorSelection, type Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it } from "vitest"

import { type LinkDropRequest, linkDrop, pasteUrlLink } from "./index.ts"

const views: EditorView[] = []

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
})

/** A view on a real (attached) DOM node, with the given extensions. */
function editor(extensions: Extension[]): EditorView {
  const parent = document.createElement("div")
  document.body.append(parent)
  const view = new EditorView({ doc: "", parent, extensions })
  views.push(view)
  return view
}

/** A host that records the drop requests it was asked for. */
function recorder(): {
  drop(request: LinkDropRequest): void
  requests: LinkDropRequest[]
} {
  const requests: LinkDropRequest[] = []
  return { requests, drop: (request) => requests.push(request) }
}

/**
 * Fires `type` on the view's content with the given extra properties — the
 * shape a drag or clipboard event has in the browser. Returns whether the
 * event was handled: CodeMirror calls `preventDefault` on it when a handler
 * took it, which is what makes `dispatchEvent` return false.
 */
function fire(
  view: EditorView,
  type: string,
  props: Record<string, unknown>,
): boolean {
  const event = new Event(type, { bubbles: true, cancelable: true })
  for (const [name, value] of Object.entries(props))
    Object.defineProperty(event, name, { value })
  return !view.contentDOM.dispatchEvent(event)
}

/** A stand-in for the drag data, carrying the given types and values. */
function dragData(values: Record<string, string>): DataTransfer {
  return {
    types: Object.keys(values),
    getData: (type: string) => values[type] ?? "",
    dropEffect: "none",
  } as unknown as DataTransfer
}

describe("dropping a tree item into the editor", () => {
  it("asks the host for the link and inserts it where the item was dropped", () => {
    const host = recorder()
    const view = editor([linkDrop(host)])

    const handled = fire(view, "drop", {
      dataTransfer: dragData({ "text/rocky-path": "Work/Ideas.typ" }),
      clientX: 0,
      clientY: 0,
    })

    expect(handled).toBe(true)
    expect(host.requests).toHaveLength(1)
    expect(host.requests[0]?.path).toBe("Work/Ideas.typ")

    host.requests[0]?.insert('#link("rocky:Ideas")[Ideas]')
    expect(view.state.doc.toString()).toBe('#link("rocky:Ideas")[Ideas]')
  })

  it("carries the selected text, so the host can use it as the link text", () => {
    const host = recorder()
    const view = editor([linkDrop(host)])
    view.dispatch({
      changes: { from: 0, insert: "ideas" },
      selection: EditorSelection.range(0, 5),
    })

    fire(view, "drop", {
      dataTransfer: dragData({ "text/rocky-path": "Work/Ideas.typ" }),
      clientX: 0,
      clientY: 0,
    })

    expect(host.requests).toHaveLength(1)
    expect(host.requests[0]?.selection).toBe("ideas")
  })

  it("accepts the tree's drag as a link drop, not a move", () => {
    const view = editor([linkDrop(recorder())])
    const data = dragData({ "text/rocky-path": "Work/Ideas.typ" })

    const handled = fire(view, "dragover", { dataTransfer: data })

    // The drop is allowed (CodeMirror prevented the default), and it is a
    // link drop: the tree picked the item up as a move, here it is not.
    expect(handled).toBe(true)
    expect(data.dropEffect).toBe("link")
  })

  it("leaves a drop without the tree's path type to CodeMirror", () => {
    const host = recorder()
    const view = editor([linkDrop(host)])

    fire(view, "drop", {
      dataTransfer: dragData({}),
      clientX: 0,
      clientY: 0,
    })

    expect(host.requests).toHaveLength(0)
    expect(view.state.doc.toString()).toBe("")
  })
})

describe("pasting a URL over a selection", () => {
  it("wraps the selection in a link", () => {
    const view = editor([pasteUrlLink()])
    view.dispatch({
      changes: { from: 0, insert: "Rocky" },
      selection: EditorSelection.range(0, 5),
    })

    const handled = fire(view, "paste", {
      clipboardData: dragData({ "text/plain": "https://rocky.md" }),
    })

    expect(handled).toBe(true)
    expect(view.state.doc.toString()).toBe('#link("https://rocky.md")[Rocky]')
  })

  it("leaves an empty selection to CodeMirror's default paste", () => {
    const view = editor([pasteUrlLink()])

    fire(view, "paste", {
      clipboardData: dragData({ "text/plain": "https://rocky.md" }),
    })

    // CodeMirror's own paste inserts the URL as plain text; the link wrap
    // only happens over a selection.
    expect(view.state.doc.toString()).toBe("https://rocky.md")
  })

  it("leaves a non-URL clipboard to CodeMirror's default paste", () => {
    const view = editor([pasteUrlLink()])
    view.dispatch({
      changes: { from: 0, insert: "Rocky" },
      selection: EditorSelection.range(0, 5),
    })

    fire(view, "paste", {
      clipboardData: dragData({ "text/plain": "just text" }),
    })

    expect(view.state.doc.toString()).toBe("just text")
  })

  it("leaves a URL that would break the link source to CodeMirror", () => {
    const view = editor([pasteUrlLink()])
    view.dispatch({
      changes: { from: 0, insert: "Rocky" },
      selection: EditorSelection.range(0, 5),
    })

    fire(view, "paste", {
      clipboardData: dragData({ "text/plain": 'https://ex"ample.com' }),
    })

    // The quote would end the `#link("…")` string early, so the URL goes in
    // as plain text rather than a broken link.
    expect(view.state.doc.toString()).toBe('https://ex"ample.com')
  })
})
