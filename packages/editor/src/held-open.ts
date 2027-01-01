// Rocky: what the cursor opened in a note, such as a Typst block that shows its
// source, closes when the editor loses the focus. A menu about the text there
// takes the focus, and holds it open meanwhile.

import { StateEffect } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"

/**
 * Holds open what the cursor opened, or no longer does; `focused` says whether
 * the editor has the focus now.
 */
export const heldOpenEffect = StateEffect.define<{
  held: boolean
  focused: boolean
}>()

/** Holds what the cursor opened in `view`, until the function it gives runs. */
export function holdOpen(view: EditorView): () => void {
  view.dispatch({ effects: heldOpenEffect.of({ held: true, focused: true }) })
  return () => {
    if (!view.dom.isConnected) return
    const { hasFocus } = view
    view.dispatch({
      effects: heldOpenEffect.of({ held: false, focused: hasFocus }),
    })
  }
}
