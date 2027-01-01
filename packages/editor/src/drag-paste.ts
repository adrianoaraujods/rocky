// Rocky: linking by dragging from the tree and by pasting URLs (issue #64,
// ADR-0021). Dropping a tree item asks the host for the link and inserts it
// where the item was dropped; pasting an http(s) URL over a selection wraps it.
// As with the picker, the editor never builds the target itself (the vault's
// index decides what is unique), so it only reports what was dropped and applies the text the host chooses.

import { EditorState, type Extension, Facet } from "@codemirror/state"
import { EditorView } from "@codemirror/view"

/** The drag data type carrying a dragged tree item's vault path. */
export const ROCKY_DRAG_PATH_TYPE = "text/rocky-path"

/** What dropped tree items need to place the links they become. */
export type LinkDropRequest = {
  /** The vault paths of the dragged tree items: most often one. */
  paths: readonly string[]
  /** The editor's selected text, empty when nothing was selected. */
  selection: string
  /** The editor they were dropped on. */
  view: EditorView
  /** Puts `text`, the links to insert, at the drop position. */
  insert(text: string): void
}

/** How the host answers tree items dropped into the editor. */
export type LinkDropHost = {
  /** The user dropped the tree items at `paths`; build their links and insert them. */
  drop(request: LinkDropRequest): void
}

type LinkDropOptions = {
  /** The end of the note's properties header, which stays above any link. */
  headerEnd?: (state: EditorState) => number | null
  /** Whether a link dropped on a block that is drawn goes in a paragraph below. */
  belowBlocks?: boolean
}

const linkDropFacet = Facet.define<{ host: LinkDropHost } & LinkDropOptions>()

/** Finds the editors that take links now: those with `linkDrop` to write in. */
export const TAKES_LINKS = "[data-takes-links]"

/**
 * Has the editor take tree items dropped on its note, as links to them at the
 * drop position, the selection becoming the link's text — as in the picker.
 * The app handles the drag, over the note's margins too, and calls `dropLinks`.
 */
export function linkDrop(
  host: LinkDropHost,
  options: LinkDropOptions = {},
): Extension {
  return [
    linkDropFacet.of({ host, ...options }),
    EditorView.editorAttributes.compute(
      [EditorState.readOnly],
      (state): Record<string, string> =>
        state.readOnly ? {} : { "data-takes-links": "" },
    ),
  ]
}

/**
 * Drops the tree items at `paths` in the editor whose element is `editor`, at
 * the place in its text nearest to `point`. False when it takes none.
 */
export function dropLinks(
  editor: Element,
  paths: readonly string[],
  point: { x: number; y: number },
): boolean {
  const view =
    editor instanceof HTMLElement ? EditorView.findFromDOM(editor) : null
  const [drop] = view?.state.facet(linkDropFacet) ?? []
  if (!view || !drop || view.state.readOnly) return false
  const { state } = view
  let from = view.posAtCoords(point, false)
  let before = ""
  const header = from === 0 ? (drop.headerEnd?.(state) ?? null) : null
  if (header !== null) {
    // A header is one only at the very top of the file.
    if (header < state.doc.length) from = header + 1
    else [from, before] = [header, "\n"]
  } else if (drop.belowBlocks) {
    const block = view.lineBlockAt(from)
    if (block.widget) {
      from = block.to
      before = "\n\n"
    }
  }
  const { main } = state.selection
  drop.host.drop({
    paths,
    selection: state.sliceDoc(main.from, main.to),
    view,
    insert(text) {
      // The text may be shorter by now.
      const at = Math.min(from, view.state.doc.length)
      view.dispatch({
        changes: { from: at, insert: `${before}${text}` },
        userEvent: "input.drop",
      })
      view.focus()
    },
  })
  return true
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
      return pasteUrl(view, event.clipboardData?.getData("text/plain") ?? "")
    },
  })
}

/** Makes the selection of a Typst note a link to `url`; false when it can't. */
export function pasteUrl(view: EditorView, url: string): boolean {
  const { from, to, empty } = view.state.selection.main
  if (view.state.readOnly || empty || !isLinkUrl(url)) return false
  view.dispatch({
    changes: {
      from,
      to,
      insert: `#link("${url}")[${view.state.sliceDoc(from, to)}]`,
    },
    userEvent: "input.paste",
  })
  return true
}

/** Whether `value` is an http(s) URL that fits inside a `#link("…")` string. */
function isLinkUrl(value: string): boolean {
  return /^https?:\/\/\S+$/.test(value) && !/["\\]/.test(value)
}
