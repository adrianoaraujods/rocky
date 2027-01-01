import { isolateHistory } from "@codemirror/commands"
import { type Annotation, Transaction } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import {
  documentText,
  external,
  fileText,
  resetLineEndings,
} from "@rocky/editor"

import type { Autosave } from "./use-autosave.ts"
import { type Change, type ChangeOf, rebasedChanges } from "./text-merge.ts"

/** The one change that turns `before` into `after`. */
export function smallestChange(before: string, after: string): Change {
  let start = 0
  const shorter = Math.min(before.length, after.length)
  while (start < shorter && before[start] === after[start]) start++
  let end = 0
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++
  return {
    from: start,
    to: before.length - end,
    insert: after.slice(start, after.length - end),
  }
}

/** Has `editor` show `text`, the file as another program or tab left it. */
export function takeFileText(
  editor: EditorView,
  text: string,
  ...annotations: Annotation<unknown>[]
) {
  if (fileText(editor.state) === text) return
  const before = editor.state.doc.toString()
  const after = documentText(text)
  editor.dispatch({
    changes: smallestChange(before, after),
    effects: resetLineEndings(text),
    annotations: [
      external.of(true),
      // Undoing only other line endings would show nothing, and save them with
      // the next edit.
      Transaction.addToHistory.of(before !== after),
      ...annotations,
    ],
  })
}

/**
 * Has `editor` show `text`, typed in another editor of the file. Undo goes
 * through what was typed in this one alone.
 */
export function mirrorText(editor: EditorView, text: string) {
  if (fileText(editor.state) === text) return
  editor.dispatch({
    changes: smallestChange(editor.state.doc.toString(), documentText(text)),
    effects: resetLineEndings(text),
    annotations: [external.of(true), Transaction.addToHistory.of(false)],
  })
}

/**
 * Drops the edits that `save` could not write: `editor` shows the file's text
 * again. Undo brings them back. Returns that text.
 */
export function discardEdits(
  editor: EditorView | null,
  { discard }: Pick<Autosave, "discard">,
): string | undefined {
  if (!editor) return undefined
  const text = discard()
  if (text === undefined) return undefined
  // Apart from what was typed just before, which one undo would take too.
  takeFileText(editor, text, isolateHistory.of("full"))
  return text
}

/**
 * Has `editor`, whose text was `base` before the edits not saved yet, take the
 * change that made `base` into `text` in the file, and keep those edits. Undo
 * leaves the change alone. Returns the text to save.
 */
export function mergeFileText(
  editor: EditorView,
  base: string,
  text: string,
  of: ChangeOf,
): string {
  editor.dispatch({
    changes: rebasedChanges(
      documentText(base),
      editor.state.doc.toString(),
      documentText(text),
      of,
    ),
    annotations: [external.of(true), Transaction.addToHistory.of(false)],
  })
  return fileText(editor.state)
}
