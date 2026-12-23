import { Annotation, ChangeSet, Transaction } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import { documentText, fileText, resetLineEndings } from "@rocky/editor"

type Change = { from: number; to: number; insert: string }

/** Marks a change the editor takes from the file, rather than an edit to save. */
export const external = Annotation.define<boolean>()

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
export function takeFileText(editor: EditorView, text: string) {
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
    ],
  })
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
): string {
  editor.dispatch({
    changes: rebasedChanges(
      documentText(base),
      editor.state.doc.toString(),
      documentText(text),
    ),
    annotations: [external.of(true), Transaction.addToHistory.of(false)],
  })
  return fileText(editor.state)
}

/**
 * What turns `base` into `theirs`, as changes to `ours`, another text made
 * from `base`. Where both changed the same link, `ours` stays.
 */
export function rebasedChanges(
  base: string,
  ours: string,
  theirs: string,
): ChangeSet {
  const own = changesBetween(base, ours)
  const free = wholeTargets(base, changesBetween(base, theirs)).filter(
    (change) =>
      own.every(({ from, to }) => change.to <= from || change.from >= to),
  )
  return ChangeSet.of(free, base.length).map(ChangeSet.of(own, base.length))
}

/** What a link's target is written between. */
const DELIMITER = /[[\]()"<>\n]/

/**
 * `changes` to `text`, each grown to the whole link target it is in: half a
 * target put into one that was edited would point nowhere.
 */
function wholeTargets(text: string, changes: Change[]): Change[] {
  const whole: Change[] = []
  for (const change of changes) {
    let { from, to } = change
    const last = whole.at(-1)
    while (from > (last?.to ?? 0) && !DELIMITER.test(text[from - 1])) from--
    while (to < text.length && !DELIMITER.test(text[to])) to++
    if (last && change.from < last.to) {
      // In the same target as the change before it, which reaches its end.
      const rest = text.slice(change.from, last.to)
      last.insert = last.insert.slice(0, -rest.length) + change.insert
      last.insert += text.slice(change.to, to)
      last.to = to
    } else {
      const { insert } = change
      const before = text.slice(from, change.from)
      whole.push({
        from,
        to,
        insert: before + insert + text.slice(change.to, to),
      })
    }
  }
  return whole
}

/** Past this many differences, a stretch is taken as replaced whole. */
const MAX_DIFFERENCES = 500

function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

function wordsOf(text: string): string[] {
  return text.match(/[\p{L}\p{N}_]+|[^]/gu) ?? []
}

/** The changes that turn `before` into `after`: by line, and then by word. */
function changesBetween(before: string, after: string): Change[] {
  return differences(linesOf(before), linesOf(after)).flatMap((lineChange) =>
    differences(
      wordsOf(before.slice(lineChange.from, lineChange.to)),
      wordsOf(lineChange.insert),
    ).map(({ from, to, insert }) => ({
      from: lineChange.from + from,
      to: lineChange.from + to,
      insert,
    })),
  )
}

/** The differences of two lists of pieces of text (Myers' algorithm). */
function differences(before: string[], after: string[]): Change[] {
  let start = 0
  const shorter = Math.min(before.length, after.length)
  while (start < shorter && before[start] === after[start]) start++
  let end = 0
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++
  const a = before.slice(start, before.length - end)
  const b = after.slice(start, after.length - end)
  const offset = before.slice(0, start).join("").length
  if (a.length === 0 && b.length === 0) return []

  // `reached[k]` is how far into `a` the furthest path on diagonal `k` got.
  let reached = new Map([[1, 0]])
  const steps: Map<number, number>[] = []
  let found = false
  for (let d = 0; !found && d <= MAX_DIFFERENCES; d++) {
    steps.push(reached)
    const next = new Map<number, number>()
    for (let k = -d; k <= d; k += 2) {
      let x = cameDown(reached, k, d)
        ? (reached.get(k + 1) ?? 0)
        : (reached.get(k - 1) ?? 0) + 1
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++
      next.set(k, x)
      if (x >= a.length && x - k >= b.length) {
        found = true
        break
      }
    }
    reached = next
  }
  if (!found)
    return [
      { from: offset, to: offset + a.join("").length, insert: b.join("") },
    ]

  // Back along the path: which pieces of each list the other does not have.
  const removed = new Set<number>()
  const added = new Set<number>()
  let x = a.length
  let y = b.length
  for (let d = steps.length - 1; d > 0; d--) {
    const k = x - y
    const down = cameDown(steps[d], k, d)
    const from = down ? k + 1 : k - 1
    x = steps[d].get(from) ?? 0
    y = x - from
    if (down) added.add(y)
    else removed.add(x)
  }

  const changes: Change[] = []
  let at = offset
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    const change = { from: at, to: at, insert: "" }
    while (removed.has(i) || added.has(j)) {
      if (removed.has(i)) change.to += a[i++].length
      else change.insert += b[j++]
    }
    at = change.to
    if (change.to > change.from || change.insert) changes.push(change)
    if (i < a.length) at += a[i].length
    i++
    j++
  }
  return changes
}

/** Whether the path on diagonal `k` came to step `d` by adding a piece. */
function cameDown(reached: Map<number, number>, k: number, d: number) {
  return (
    k === -d ||
    (k !== d && (reached.get(k - 1) ?? -1) < (reached.get(k + 1) ?? -1))
  )
}
