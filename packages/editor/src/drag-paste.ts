// Rocky: linking by dragging from the tree and by pasting URLs (issue #64,
// ADR-0021). Dropping a tree item — the drag carries its vault path — asks
// the host for the link and inserts it where the item was dropped; pasting
// an http(s) URL over a selection wraps it. As with the picker, the editor
// never builds the target itself (the vault's index decides what is unique),
// so it only reports what was dropped and applies the text the host chooses.

import { type Extension } from "@codemirror/state"
import { EditorView } from "@codemirror/view"

/** The drag data type carrying a dragged tree item's vault path: the tree
 * sets it on dragstart, the editor reads it on drop. */
export const ROCKY_DRAG_PATH_TYPE = "text/rocky-path"

/** What a dropped tree item needs to place the link it becomes. */
export type LinkDropRequest = {
  /** The dragged tree item's vault path. */
  path: string
  /** The editor's selected text, empty when nothing was selected. */
  selection: string
  /** Replaces the drop position with `text`, the link to insert. */
  insert(text: string): void
}

/** How the host answers a tree item dropped into the editor. */
export type LinkDropHost = {
  /** The user dropped the tree item at `path`; build its link and insert it. */
  drop(request: LinkDropRequest): void
}

/**
 * Dropping a tree item into the editor inserts a link to it at the drop
 * position, the selection becoming the link's text — as in the picker. The
 * tree picks items up as moves; over the editor the drag is answered as a
 * link drop, so nothing moves. Drags without the tree's path type are left
 * to CodeMirror.
 */
export function linkDrop(host: LinkDropHost): Extension {
  return EditorView.domEventHandlers({
    dragover(event) {
      if (!event.dataTransfer?.types.includes(ROCKY_DRAG_PATH_TYPE))
        return false
      // Allowing the drop is what makes the `drop` event fire at all.
      event.preventDefault()
      event.dataTransfer.dropEffect = "link"
      return true
    },
    drop(event, view) {
      const path = event.dataTransfer?.getData(ROCKY_DRAG_PATH_TYPE)
      if (!path || view.state.readOnly) return false
      const selection = view.state.selection.main
      // The link goes where the item was dropped; when the coordinates do
      // not map into the document (a drop on the editor's padding, say), it
      // goes where the cursor was.
      const from =
        view.posAtCoords({ x: event.clientX, y: event.clientY }, false) ??
        selection.head
      host.drop({
        path,
        selection: view.state.sliceDoc(selection.from, selection.to),
        insert(text) {
          view.dispatch({
            changes: { from, insert: text },
            userEvent: "input.drop",
          })
          view.focus()
        },
      })
      return true
    },
  })
}

/**
 * Pasting an http(s) URL over a selection wraps it in a Typst link,
 * `#link("<url>")[<selection>]`. An empty selection, a non-URL clipboard, or
 * a URL that would break the link source (a quote or backslash, which the
 * Typst string would misread) is left to CodeMirror's default paste.
 */
export function pasteUrlLink(): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const selection = view.state.selection.main
      if (view.state.readOnly || selection.empty) return false
      const url = event.clipboardData?.getData("text/plain") ?? ""
      if (!isLinkUrl(url)) return false
      const text = view.state.sliceDoc(selection.from, selection.to)
      view.dispatch({
        changes: {
          from: selection.from,
          to: selection.to,
          insert: `#link("${url}")[${text}]`,
        },
        userEvent: "input.paste",
      })
      return true
    },
  })
}

/** Whether `value` is an http(s) URL that fits inside a `#link("…")` string. */
function isLinkUrl(value: string): boolean {
  return /^https?:\/\/\S+$/.test(value) && !/["\\]/.test(value)
}
