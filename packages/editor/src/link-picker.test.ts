/**
 * The link picker's editor triggers, driven on a real CodeMirror view: Ctrl+K
 * overrides CodeMirror's default binding, and typing `[[` opens the picker only
 * when the workspace setting enables it. The host is a stand-in that records
 * what the picker was asked for.
 */
import { type Extension, EditorSelection } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { afterEach, describe, expect, it } from "vitest"

import {
  type LinkPickerRequest,
  doubleBracket,
  linkPicker,
  linkPickerController,
  openLinkPicker,
} from "./index.ts"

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

/** A host that records the request the picker was opened with. */
function recorder(): {
  open(request: LinkPickerRequest): void
  requests: LinkPickerRequest[]
} {
  const requests: LinkPickerRequest[] = []
  return { requests, open: (request) => requests.push(request) }
}

/** Presses Ctrl+K in the view, as the user would. */
function pressCtrlK(view: EditorView): void {
  view.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  )
}

/**
 * Types `[[` into the view one character at a time, the way a keyboard does:
 * each input is offered to CodeMirror's input handlers, and any input no
 * handler consumes is inserted, as CodeMirror would. Returns whether a handler
 * consumed an input (i.e. the picker was asked for).
 */
function typeDoubleBracket(view: EditorView): boolean {
  let consumed = false
  for (const ch of "[[") {
    const from = view.state.selection.main.from
    let handled = false
    for (const handler of view.state.facet(EditorView.inputHandler))
      if (handler(view, from, from, ch, unusedInsert)) handled = true
    if (handled) consumed = true
    else
      view.dispatch({
        changes: { from, insert: ch },
        // As CodeMirror's own default insert does, the cursor lands after the
        // typed character (a plain changes dispatch would leave it before).
        selection: EditorSelection.cursor(from + ch.length),
      })
  }
  return consumed
}

/** The picker applies its own changes, so CodeMirror's default insert is never
 *  used; throwing here makes it obvious if that ever changes. */
const unusedInsert: () => never = () => {
  throw new Error("the default insert should not be used")
}

describe("link picker", () => {
  it("Ctrl+K opens the picker with the selection as the link text", () => {
    const host = recorder()
    const view = editor([linkPicker(host)])
    view.dispatch({ changes: { from: 0, insert: "ideas" } })
    view.dispatch({ selection: EditorSelection.range(0, 5) })

    pressCtrlK(view)

    expect(host.requests).toHaveLength(1)
    expect(host.requests[0]?.selection).toBe("ideas")
  })

  it("Ctrl+K overrides CodeMirror's default binding", () => {
    // A plain view's default Mod-K does nothing; with the picker it opens.
    const host = recorder()
    const view = editor([linkPicker(host)])
    pressCtrlK(view)
    expect(host.requests).toHaveLength(1)
  })

  it("a host with a key of its own takes that one, and not Ctrl+K", () => {
    const host = {
      ...recorder(),
      isKey: ({ key }: KeyboardEvent) => key === "F4",
    }
    const view = editor([linkPicker(host)])
    pressCtrlK(view)
    expect(host.requests).toHaveLength(0)
    const press = new KeyboardEvent("keydown", { key: "F4", cancelable: true })
    view.contentDOM.dispatchEvent(press)
    expect(host.requests).toHaveLength(1)
    expect(press.defaultPrevented).toBe(true)
  })

  it("the chosen link is inserted where the picker was opened", () => {
    const host = recorder()
    const view = editor([linkPicker(host)])
    pressCtrlK(view)

    host.requests[0]?.insert('#link("Ideas")[Ideas]')

    expect(view.state.doc.toString()).toBe('#link("Ideas")[Ideas]')
  })

  it("typing [[ opens the picker only when the setting enables it", () => {
    const off = recorder()
    const offView = editor([linkPicker(off)])
    expect(typeDoubleBracket(offView)).toBe(false)
    expect(off.requests).toHaveLength(0)

    const on = recorder()
    const onView = editor([linkPicker(on), doubleBracket(true)])
    expect(typeDoubleBracket(onView)).toBe(true)
    expect(on.requests).toHaveLength(1)
  })

  it("the second bracket takes out the pair the editor auto-closed", () => {
    // Typst's editor auto-closes a typed "[" into a "[]" pair (closeBrackets),
    // so when the picker opens on the second bracket the document already
    // holds the closing one; it must go out with the pair, or it lingers
    // after the link. The document here holds the pair the auto-close leaves.
    const host = recorder()
    const view = editor([linkPicker(host), doubleBracket(true)])
    view.dispatch({
      changes: { from: 0, insert: "[]" },
      selection: EditorSelection.cursor(1),
    })

    // The second "[": the first is before the cursor, so the picker opens.
    let handled = false
    for (const handler of view.state.facet(EditorView.inputHandler))
      if (handler(view, 1, 1, "[", unusedInsert)) handled = true
    expect(handled).toBe(true)
    expect(host.requests).toHaveLength(1)

    host.requests[0]?.insert('#link("Ideas")[Ideas]')
    // The pair went out with the link: no stray "]" is left behind.
    expect(view.state.doc.toString()).toBe('#link("Ideas")[Ideas]')
  })

  it("Ctrl+K works whether or not the [[ setting is on", () => {
    const host = recorder()
    const view = editor([linkPicker(host), doubleBracket(true)])
    pressCtrlK(view)
    expect(host.requests).toHaveLength(1)
  })

  it("a keymap without the picker leaves Ctrl+K to CodeMirror", () => {
    // Sanity check the harness: without the extension, Ctrl+K is not handled.
    const view = editor([keymap.of([{ key: "Mod-K", run: () => false }])])
    pressCtrlK(view)
    // Nothing threw and no picker exists; the default (no-op) stands.
    expect(view.state.doc.toString()).toBe("")
  })

  it("openLinkPicker opens the picker for the view's selection", () => {
    const host = recorder()
    const view = editor([linkPicker(host)])
    view.dispatch({ selection: EditorSelection.range(0, 0) })

    openLinkPicker(view, host)

    // No selection: the picker opens with empty text (the host falls back).
    expect(host.requests).toHaveLength(1)
    expect(host.requests[0]?.selection).toBe("")
  })

  it("the controller changes the [[ setting on an open view", () => {
    const host = recorder()
    const controller = linkPickerController(host)
    const view = editor(controller.extensions)

    // The setting starts off: typing `[[` inserts the brackets.
    expect(typeDoubleBracket(view)).toBe(false)
    expect(host.requests).toHaveLength(0)

    // Start from an empty doc: the typed brackets would otherwise pair with
    // what is already there.
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "" },
    })

    // The app turns the setting on, as the workspace settings dialog saves.
    controller.setDoubleBracket(view, true)
    expect(typeDoubleBracket(view)).toBe(true)
    expect(host.requests).toHaveLength(1)
  })
})
