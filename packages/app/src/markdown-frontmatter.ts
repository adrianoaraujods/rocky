// A Markdown note's frontmatter (ADR-0031) in live preview: the properties
// panel shows it, so the editor hides its text and keeps the caret and edits
// out of it. The host says whether the panel can show it; frontmatter it
// cannot read stays in the text, to be fixed there.

import type { NoteProperties } from "@rocky/client"
import {
  EditorSelection,
  EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Text,
  type Transaction,
} from "@codemirror/state"
import { Decoration, EditorView } from "@codemirror/view"

import { external } from "./code-tab.tsx"

/** The end of the frontmatter's closing line, as `rocky-core` finds it. */
function frontmatterEnd(doc: Text): number | null {
  if (doc.line(1).text.trimEnd() !== "---") return null
  for (let number = 2; number <= doc.lines; number++) {
    const line = doc.line(number)
    const text = line.text.trimEnd()
    if (text === "---" || text === "...") return line.to
  }
  return null
}

const EMPTY = /^---\s*\n\s*(?:---|\.\.\.)\s*(?:\n|$)/

/** Whether the panel shows all that the frontmatter of `text` holds. */
export function panelShows(read: NoteProperties, text: string): boolean {
  if (read.properties.length > 0) return true
  return read.error === null && (read.header === null || EMPTY.test(text))
}

const setInPanel = StateEffect.define<boolean>()
/** Outlives a change of mode, unlike the rest, so going back needs no read. */
const inPanelField = StateField.define<boolean>({
  create: () => true,
  update: (value, transaction) =>
    transaction.effects.find((effect) => effect.is(setInPanel))?.value ?? value,
})

/** Remembers whether the panel shows the note's frontmatter. */
export const frontmatterPanel: Extension = inPanelField

export function setFrontmatterInPanel(view: EditorView, inPanel: boolean) {
  if (view.state.field(inPanelField, false) === inPanel) return
  view.dispatch({ effects: setInPanel.of(inPanel) })
}

/** The editor lost focus, so nobody is writing at the caret. */
const blurred = StateEffect.define<null>()

type Frontmatter = {
  end: number | null
  hidden: boolean
  /** The text was last changed here, and the editor has kept focus since. */
  writing: boolean
}

const frontmatterField = StateField.define<Frontmatter>({
  create(state) {
    const end = frontmatterEnd(state.doc)
    const hidden = end !== null && state.field(inPanelField)
    return { end, hidden, writing: false }
  },
  update(value, transaction) {
    const { state, docChanged } = transaction
    const end = docChanged ? frontmatterEnd(state.doc) : value.end
    const writing = docChanged
      ? !transaction.annotation(external)
      : value.writing && !transaction.effects.some((e) => e.is(blurred))
    // Frontmatter being written or fixed stays until the caret leaves it,
    // instead of vanishing under it the moment it can be read.
    const hidden =
      end !== null &&
      state.field(inPanelField) &&
      (value.hidden ||
        !writing ||
        state.selection.ranges.every((range) => range.from > end))
    return end === value.end &&
      hidden === value.hidden &&
      writing === value.writing
      ? value
      : { end, hidden, writing }
  },
  provide: (field) =>
    EditorView.decorations.compute([field, "doc"], (state) => {
      const { end, hidden } = state.field(field)
      if (!hidden || end === null) return Decoration.none
      // With no line after it, its own last line is left to write on.
      const block = end < state.doc.length
      return Decoration.set(Decoration.replace({ block }).range(0, end))
    }),
})

/** Where the text after hidden frontmatter starts, or 0 when none is hidden. */
function bodyStart(state: EditorState): number {
  const { end, hidden } = state.field(frontmatterField, false) ?? {}
  return hidden && end != null ? Math.min(end + 1, state.doc.length) : 0
}

/** The selection moved out of hidden frontmatter, or null if it is not in it. */
function selectionInBody(state: EditorState): EditorSelection | null {
  const start = bodyStart(state)
  const { ranges, mainIndex } = state.selection
  if (ranges.every((range) => range.from >= start)) return null
  return EditorSelection.create(
    ranges.map((range) =>
      range.from >= start
        ? range
        : EditorSelection.range(
            Math.max(range.anchor, start),
            Math.max(range.head, start),
          ),
    ),
    mainIndex,
  )
}

/** True for an edit made in the text, not by the panel or from outside. */
function isTyped(transaction: Transaction): boolean {
  return (
    !transaction.changes.empty &&
    !transaction.annotation(external) &&
    !transaction.isUserEvent("input.properties")
  )
}

/** True when nothing follows the hidden frontmatter, not even a line break. */
function endsWithFrontmatter(state: EditorState): boolean {
  const { end, hidden } = state.field(frontmatterField, false) ?? {}
  return hidden === true && end === state.doc.length
}

/** Backspace at the start of the body, for one, must not join it to `---`. */
const keepFrontmatter = EditorState.changeFilter.of((transaction) => {
  const { startState } = transaction
  const start = bodyStart(startState)
  if (start === 0 || !isTyped(transaction)) return true
  // The caret's line is the frontmatter's own until the body has one.
  if (transaction.isUserEvent("input.copyline"))
    return !endsWithFrontmatter(startState)
  let touched = false
  transaction.changes.iterChangedRanges((from) => {
    if (from < start) touched = true
  })
  if (!touched) return true
  // Half of a moved line would be a lost or a doubled one.
  return transaction.isUserEvent("move") ? false : [0, start]
})

/** Completes edits at the start of the body, next to hidden frontmatter. */
const startBody = EditorState.transactionFilter.of((transaction) => {
  const { startState } = transaction
  const start = bodyStart(startState)
  if (start === 0 || !isTyped(transaction)) return transaction
  // The first text after frontmatter that ends the file goes on a new line.
  if (endsWithFrontmatter(startState)) {
    const insert = startState.doc.line(1).text.endsWith("\r") ? "\r\n" : "\n"
    return [{ changes: { from: start, insert } }, transaction]
  }
  // Deleting a line takes the line break before it, which the first line of
  // the body has to leave: it takes the one after it instead.
  if (transaction.isUserEvent("delete.line")) {
    let rest = -1
    transaction.changes.iterChangedRanges((from, to) => {
      if (from === start && to < startState.doc.length) rest = to
    })
    if (rest >= 0)
      return [transaction, { changes: { from: rest, to: rest + 1 } }]
  }
  return transaction
})

const caretInBody = [
  EditorState.transactionFilter.of((transaction) => {
    if (!transaction.selection && !transaction.docChanged) return transaction
    const selection = selectionInBody(transaction.state)
    return selection
      ? [transaction, { selection, sequential: true }]
      : transaction
  }),
  // Undo skips the filter, and hiding the frontmatter can catch the caret in it.
  EditorView.updateListener.of(({ view }) => {
    const selection = selectionInBody(view.state)
    if (selection) view.dispatch({ selection })
  }),
]

/** Hides the frontmatter the panel shows. Needs `frontmatterPanel`. */
export const hideFrontmatter: Extension = [
  frontmatterField,
  EditorView.focusChangeEffect.of((_state, focusing) =>
    focusing ? null : blurred.of(null),
  ),
  keepFrontmatter,
  // Filters run last to first: the caret is placed in the final text.
  caretInBody,
  startBody,
]
