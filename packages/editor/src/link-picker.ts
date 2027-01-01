// Rocky: the link picker (issue #62, ADR-0021). Ctrl+K — and, when the
// workspace setting enables it, typing `[[` — ask the host to open its link
// picker; the target the user picks is inserted as a `#link` where the
// selection was. The editor never builds the target itself (the vault's index
// decides what is unique), so it only reports what was selected and applies
// the text the host chooses.

import {
  Compartment,
  EditorSelection,
  Prec,
  type Extension,
  Facet,
} from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"

/** What the picker needs to place the link it builds. */
export type LinkPickerRequest = {
  /** The selected text, which becomes the link's text. */
  selection: string
  /** Replaces where the picker was opened with `text`, the link to insert. */
  insert(text: string): void
}

/** How the host opens its link picker. */
export type LinkPickerHost = {
  /** The user asked to make a link; open the picker for it. */
  open(request: LinkPickerRequest): void
  /** Whether a key asks for a link; Ctrl+K (Cmd+K on macOS) when absent. */
  isKey?(event: KeyboardEvent): boolean
}

/** The picker's extension bundle: the triggers, plus a way to change the
 * `[[` setting on an open view without recreating the editor. */
export type LinkPickerController = {
  /** The extensions to give the EditorView. */
  extensions: Extension[]
  /** Sets the `[[` setting on `view` (`null`: no view to set it on yet). */
  setDoubleBracket(view: EditorView | null, enabled: boolean): void
}

/**
 * The picker triggers as a controller: a compartment carries the `[[`
 * setting, so the app can change it on an open view as the workspace
 * setting changes, without recreating the editor.
 */
export function linkPickerController(
  host: LinkPickerHost,
): LinkPickerController {
  const brackets = new Compartment()
  return {
    extensions: [linkPicker(host), brackets.of(doubleBracket(false))],
    setDoubleBracket(view, enabled) {
      if (!view || view.state.facet(doubleBracketFacet) === enabled) return
      view.dispatch({
        effects: brackets.reconfigure(doubleBracket(enabled)),
      })
    },
  }
}

/** Opens the host's picker for the selection in `view` — the selection,
 * empty when there is none. Ctrl+K and the toolbar's button both go
 * through here, so they open the picker the same way. */
export function openLinkPicker(view: EditorView, host: LinkPickerHost): void {
  const sel = view.state.selection.main
  openPicker(view, host, {
    from: sel.from,
    to: sel.to,
    selection: view.state.sliceDoc(sel.from, sel.to),
  })
}

/** Whether typing `[[` opens the picker, the workspace's setting (ADR-0021). */
export const doubleBracketFacet = Facet.define<boolean, boolean>({
  combine: (values) => values[0] ?? false,
})

/** Turns typing `[[` into opening the picker, when `enabled`. */
export function doubleBracket(enabled: boolean): Extension {
  return doubleBracketFacet.of(enabled)
}

/**
 * Ctrl+K, or the host's own key for it — and `[[` when the `doubleBracket`
 * setting is on — opens the host's link picker. Ctrl+K overrides CodeMirror's default binding at the highest
 * precedence, so it always wins.
 */
export function linkPicker(host: LinkPickerHost): Extension {
  return [
    Prec.highest(
      host.isKey
        ? EditorView.domEventHandlers({
            keydown(event, view) {
              if (!host.isKey?.(event)) return false
              event.preventDefault()
              openLinkPicker(view, host)
              return true
            },
          })
        : keymap.of([
            {
              key: "Mod-k",
              preventDefault: true,
              run: (view) => {
                openLinkPicker(view, host)
                return true
              },
            },
          ]),
    ),
    // Highest precedence so the picker sees the brackets before the Typst
    // editor's own bracket handling: `closeBrackets` turns a typed "[" into a
    // "[]" pair, and the second "[" must reach the picker, not the pair.
    Prec.high(
      EditorView.inputHandler.of((view, from, to, text) => {
        // Chromium appends a line break to the first character typed after a
        // focus that leaves the caret at the document start; the bracket is
        // what matters, and it goes in without the stray break.
        const bracket = text.endsWith("\n") ? text.slice(0, -1) : text
        if (bracket !== "[" && bracket !== "[[") return false
        if (!view.state.facet(doubleBracketFacet)) {
          // The setting is off, so the brackets are plain text: a clean input
          // is CodeMirror's default insert, an input with the stray break is
          // inserted without it.
          if (text === bracket) return false
          insertBrackets(view, from, to, bracket)
          return true
        }
        if (bracket === "[[") {
          // Pasted or composed in one go: nothing was inserted, so the picker
          // opens where the brackets would have gone.
          openPicker(view, host, { from, to, selection: "" })
          return true
        }
        // Typed one bracket at a time: the second "[" completes the pair when
        // the first is already before the cursor.
        if (from > 0 && view.state.sliceDoc(from - 1, from) === "[") {
          // The first "[" was auto-closed into a "[]" pair; the closing
          // bracket goes out with it, or it lingers after the link.
          const end =
            to < view.state.doc.length &&
            view.state.sliceDoc(to, to + 1) === "]"
              ? to + 1
              : to
          openPicker(view, host, { from: from - 1, to: end, selection: "" })
          return true
        }
        if (text !== bracket) {
          // The stray break again: the first bracket goes in without it.
          insertBrackets(view, from, to, bracket)
          return true
        }
        return false
      }),
    ),
  ]
}

/** Inserts the typed brackets and leaves the cursor after them — what
 * CodeMirror's default insert does, minus a stray line break. */
function insertBrackets(
  view: EditorView,
  from: number,
  to: number,
  brackets: string,
): void {
  view.dispatch({
    changes: { from, to, insert: brackets },
    selection: EditorSelection.cursor(from + brackets.length),
  })
}

/**
 * Hands the picker the text the link should carry and a way to insert the
 * chosen link. The range is replaced when the link is inserted: the selection
 * for Ctrl+K, or the typed `[[` itself (the shortcut is never stored, ADR-0021).
 */
function openPicker(
  view: EditorView,
  host: LinkPickerHost,
  at: { from: number; to: number; selection: string },
): void {
  const { from, to, selection } = at
  host.open({
    selection,
    insert(text) {
      view.dispatch({
        changes: { from, to, insert: text },
        userEvent: "input.paste",
      })
      view.focus()
    },
  })
}
