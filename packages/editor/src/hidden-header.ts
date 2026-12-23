// Added by Rocky (not from Typbase).
//
// What keeps a hidden properties header whole while the text after it is
// edited: the caret, selections and typed edits stay out of it. Typst notes
// (ADR-0020) and Markdown notes (ADR-0031) hide theirs in live preview.

import {
  type ChangeSpec,
  EditorSelection,
  EditorState,
  type Extension,
  Transaction,
} from "@codemirror/state"
import { EditorView } from "@codemirror/view"

export type HiddenHeader = {
  /** The end of the header's last line, or null when none is hidden. */
  end: (state: EditorState) => number | null
  /** Whether an edit is not the user's own, and so may change the header. */
  fromOutside: (transaction: Transaction) => boolean
}

/** Keeps the caret and typed edits out of a header the host hides. */
export function guardHiddenHeader({
  end,
  fromOutside,
}: HiddenHeader): Extension {
  /** Where the text after the hidden header starts, or 0 when none is. */
  function bodyStart(state: EditorState): number {
    const at = end(state)
    return at === null ? 0 : Math.min(at + 1, state.doc.length)
  }

  /** True when nothing follows the hidden header, not even a line break. */
  function endsWithHeader(state: EditorState): boolean {
    return end(state) === state.doc.length
  }

  /** The selection moved out of the header, or null if it is not in it. */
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
      !transaction.isUserEvent("input.properties") &&
      !fromOutside(transaction)
    )
  }

  /**
   * Text dropped on the header, or a line pasted above the caret's while that
   * one is still the header's own: it starts the body instead.
   */
  function landsInHeader(transaction: Transaction): boolean {
    if (
      !transaction.isUserEvent("input.paste") &&
      !transaction.isUserEvent("input.drop")
    )
      return false
    const start = bodyStart(transaction.startState)
    let lands = true
    transaction.changes.iterChanges((from, to) => {
      if (from !== to || from >= start) lands = false
    })
    return lands
  }

  /**
   * Deleting a line takes the line break before it. For the body's first line
   * that is the header's, and the one after the line takes its place.
   */
  function isBodyLineDeleted(transaction: Transaction): boolean {
    if (!transaction.isUserEvent("delete.line")) return false
    const { startState } = transaction
    const start = bodyStart(startState)
    let deleted = !endsWithHeader(startState)
    transaction.changes.iterChanges((from, to) => {
      if (from < start && (from !== start - 1 || to >= startState.doc.length))
        deleted = false
    })
    return deleted
  }

  /** Backspace at the start of the body, for one, must not join the two. */
  const keepHeader = EditorState.changeFilter.of((transaction) => {
    const { startState } = transaction
    const start = bodyStart(startState)
    if (start === 0 || !isTyped(transaction)) return true
    // The caret's line is the header's own until the body has one.
    if (transaction.isUserEvent("input.copyline"))
      return !endsWithHeader(startState)
    if (landsInHeader(transaction) || isBodyLineDeleted(transaction))
      return true
    let touched = false
    transaction.changes.iterChangedRanges((from) => {
      if (from < start) touched = true
    })
    if (!touched) return true
    // Half of a moved line would be a lost or a doubled one.
    return transaction.isUserEvent("move") ? false : [0, start]
  })

  /** Completes edits at the start of the body, next to the hidden header. */
  const startBody = EditorState.transactionFilter.of((transaction) => {
    const { startState } = transaction
    const start = bodyStart(startState)
    if (start === 0 || !isTyped(transaction)) return transaction
    // The first text after a header that ends the file goes on a new line.
    const lineBreak: ChangeSpec[] = []
    if (endsWithHeader(startState)) {
      const insert = startState.doc.line(1).text.endsWith("\r") ? "\r\n" : "\n"
      lineBreak.push({ from: start, insert })
    }
    if (landsInHeader(transaction)) {
      const added = [...lineBreak]
      transaction.changes.iterChanges((_from, _to, _start, _end, insert) => {
        added.push({ from: start, insert })
      })
      const changes = startState.changes(added)
      return {
        changes,
        selection: { anchor: changes.mapPos(start, 1) },
        scrollIntoView: true,
        userEvent: transaction.annotation(Transaction.userEvent),
      }
    }
    if (lineBreak.length > 0) return [{ changes: lineBreak }, transaction]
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
    // Undo skips the filter, and hiding the header can catch the caret in it.
    EditorView.updateListener.of(({ view }) => {
      const selection = selectionInBody(view.state)
      if (selection) view.dispatch({ selection })
    }),
  ]

  return [
    keepHeader,
    // Filters run last to first: the caret is placed in the final text.
    caretInBody,
    startBody,
  ]
}
