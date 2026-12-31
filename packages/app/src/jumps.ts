/** Going to a place in a note, once an editor holds it. */
import { EditorView } from "@codemirror/view"
import { toDocPosition } from "@rocky/editor"

import { holdInView, releaseScroll } from "./scroll-anchor.ts"
import { type MatchPlace, matchIn } from "./search-results.ts"

/** A place to go to in the note at `path`, once an editor holds it. */
export type Jump = {
  path: string
  visit: (view: EditorView) => void
  /** The editor it went to already; one that replaces it goes there too. */
  view?: EditorView
}

/**
 * Puts the editor's cursor at a heading, given its place in the file's text,
 * and scrolls it into view.
 */
export function scrollToHeading(view: EditorView, fileOffset: number) {
  const offset = toDocPosition(view.state, fileOffset)
  releaseScroll(view)
  // The heading may sit below the fold, in a rendered frame or in source;
  // CodeMirror scrolls to whichever the position resolves to. Focusing opens
  // the frame under the cursor, showing its source at the same height.
  view.dispatch({
    selection: { anchor: offset },
    effects: EditorView.scrollIntoView(offset, { y: "start" }),
  })
  view.focus()
}

/** Puts the cursor at a place in the file's text, and shows it. */
export function putCursorAt(view: EditorView, fileOffset: number) {
  const anchor = toDocPosition(view.state, fileOffset)
  view.dispatch({ selection: { anchor }, scrollIntoView: true })
}

/** Selects a search match and scrolls it into view. */
export function showMatch(view: EditorView, place: MatchPlace) {
  const { from, to } = matchIn(view.state.doc, place)
  view.dispatch({ selection: { anchor: from, head: to } })
  view.focus()
  // The selection a hidden properties header refused is at the text's start.
  holdInView(view, view.state.selection.main.from)
}

/**
 * Whether the user is typing somewhere: another name in the file tree, say.
 * A field whose name is already being applied (`aria-busy`) is done with.
 */
export function typingElsewhere(): boolean {
  return (
    document.activeElement?.matches(
      'input:not([aria-busy="true"]), textarea, [contenteditable="true"]',
    ) ?? false
  )
}

/** How long a jump waits for its note's editor to open. */
export const JUMP_WAIT_MS = 10_000
/** How long a jump that was made waits for a newer editor to replace it. */
export const JUMP_AGAIN_MS = 1000
