// Rocky: the link picker (issue #62, ADR-0021). Ctrl+K — and, when the
// workspace setting enables it, typing `[[` — ask the host to open its link
// picker; the target the user picks is inserted as a `#link` where the
// selection was. The editor never builds the target itself (the vault's index
// decides what is unique), so it only reports what was selected and applies
// the text the host chooses.

import { Prec, type Extension, Facet } from "@codemirror/state"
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
 * Ctrl+K — and `[[` when the `doubleBracket` setting is on — opens the host's
 * link picker. Ctrl+K overrides CodeMirror's default binding at the highest
 * precedence, so it always wins.
 */
export function linkPicker(host: LinkPickerHost): Extension {
  return [
    Prec.highest(
      keymap.of([
        {
          key: "Mod-k",
          preventDefault: true,
          run: (view) => {
            const sel = view.state.selection.main
            openPicker(view, host, {
              from: sel.from,
              to: sel.to,
              selection: view.state.sliceDoc(sel.from, sel.to),
            })
            return true
          },
        },
      ]),
    ),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (text !== "[" && text !== "[[") return false
      if (!view.state.facet(doubleBracketFacet)) return false
      if (text === "[[") {
        // Pasted or composed in one go: nothing was inserted, so the picker
        // opens where the brackets would have gone.
        openPicker(view, host, { from, to, selection: "" })
        return true
      }
      // Typed one bracket at a time: the second "[" completes the pair when the
      // first is already before the cursor.
      if (from > 0 && view.state.sliceDoc(from - 1, from) === "[") {
        openPicker(view, host, { from: from - 1, to: from, selection: "" })
        return true
      }
      return false
    }),
  ]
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
