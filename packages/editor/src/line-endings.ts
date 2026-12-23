// Added by Rocky (not from Typbase).
//
// The line endings of the file in an editor. CodeMirror's document has one
// kind of line break, so every command works on it whatever the file uses;
// this remembers what the file had, and writes it back on saving. Lines that
// are not edited keep their own ending, even in a file that mixes them.

import { invertedEffects } from "@codemirror/commands"
import {
  type ChangeDesc,
  EditorState,
  type Extension,
  MapMode,
  Prec,
  RangeSet,
  RangeSetBuilder,
  RangeValue,
  StateEffect,
  StateField,
} from "@codemirror/state"

type Ending = "\n" | "\r\n" | "\r"

/** Marks a line break of the document that was `ending` in the file. */
class OddEnding extends RangeValue {
  readonly ending: Ending

  constructor(ending: Ending) {
    super()
    this.ending = ending
  }

  override eq(other: OddEnding) {
    return this.ending === other.ending
  }
}
// Text written at either end of the line break is not part of it, and a
// deleted line break leaves nothing behind.
OddEnding.prototype.startSide = 1
OddEnding.prototype.endSide = -1

const ODD: Record<Ending, OddEnding> = {
  "\n": new OddEnding("\n"),
  "\r\n": new OddEnding("\r\n"),
  "\r": new OddEnding("\r"),
}

type LineEndings = {
  /** What most of the file uses, and what a new line gets. */
  usual: Ending
  /** The line breaks of the document that are something else in the file. */
  odd: RangeSet<OddEnding>
}

function readEndings(text: string): LineEndings {
  const found: Record<Ending, number> = { "\n": 0, "\r\n": 0, "\r": 0 }
  const breaks = () => text.matchAll(/\r\n|\r|\n/g)
  if (!text.includes("\r")) return { usual: "\n", odd: RangeSet.empty }
  for (const [ending] of breaks()) found[ending as Ending]++
  let usual: Ending = "\n"
  for (const ending of ["\r\n", "\r"] as const)
    if (found[ending] > found[usual]) usual = ending
  const odd = new RangeSetBuilder<OddEnding>()
  // How much shorter the document is than the file so far.
  let shorter = 0
  for (const { 0: ending, index } of breaks()) {
    const at = index - shorter
    if (ending !== usual) odd.add(at, at + 1, ODD[ending as Ending])
    shorter += ending.length - 1
  }
  return { usual, odd: odd.finish() }
}

function mapOdd(odd: RangeSet<OddEnding>, changes: ChangeDesc) {
  if (odd.size === 0) return odd
  // One that text was written over would be mapped to that text.
  const isKept = (at: number) =>
    changes.mapPos(at, 1, MapMode.TrackAfter) !== null
  return odd.update({ filter: isKept }).map(changes)
}

const setEndings = StateEffect.define<LineEndings>({
  map: ({ usual, odd }, changes) => ({ usual, odd: mapOdd(odd, changes) }),
})
const restoreOdd = StateEffect.define<RangeSet<OddEnding>>({ map: mapOdd })

const endingsField = StateField.define<LineEndings>({
  create: () => ({ usual: "\n", odd: RangeSet.empty }),
  update(value, { changes, docChanged, effects }) {
    let next = value
    if (docChanged && value.odd.size > 0)
      next = { ...value, odd: mapOdd(value.odd, changes) }
    // Undoing several edits at once has the first one's last.
    for (const effect of effects) {
      if (effect.is(setEndings)) next = effect.value
      if (effect.is(restoreOdd)) next = { ...next, odd: effect.value }
    }
    return next
  },
})

/**
 * Remembers the line endings of `text`, the file the editor opens with. The
 * document itself has `\n` only; `fileText` gives the file's text back.
 */
export function lineEndings(text: string): Extension {
  return [
    endingsField.init(() => readEndings(text)),
    // Empty is CodeMirror's own rule: text pasted with any kind of line break
    // is split at it. It goes before an extension that sets another.
    Prec.highest(EditorState.lineSeparator.of("")),
    // Undoing brings back the endings of the lines it brings back.
    invertedEffects.of((transaction) => {
      const before = transaction.startState.field(endingsField)
      const after = transaction.state.field(endingsField)
      if (transaction.effects.some((effect) => effect.is(setEndings)))
        return [setEndings.of(before)]
      return before.odd.size === after.odd.size
        ? []
        : [restoreOdd.of(before.odd)]
    }),
  ]
}

/** The document as its file has it, with the file's own line endings. */
export function fileText(state: EditorState): string {
  const { usual, odd } = state.field(endingsField)
  let text = ""
  let from = 0
  const add = (more: string) => {
    // A line put between the two must not make one line break of them.
    if (more.startsWith("\n") && text.endsWith("\r"))
      text = `${text.slice(0, -1)}\n`
    text += more
  }
  for (const cursor = odd.iter(); cursor.value; cursor.next()) {
    add(state.doc.sliceString(from, cursor.from, usual))
    add(cursor.value.ending)
    from = cursor.to
  }
  add(state.doc.sliceString(from, state.doc.length, usual))
  return text
}

/** A file's text as the document has it. */
export function documentText(text: string): string {
  return text.replace(/\r\n?/g, "\n")
}

/** Goes with a change that makes the document that of a file's new `text`. */
export function resetLineEndings(text: string): StateEffect<unknown> {
  return setEndings.of(readEndings(text))
}

/** Where a position of the document is in the file's text. */
export function toFileOffset(state: EditorState, position: number): number {
  const { usual, odd } = state.field(endingsField)
  const extra = usual.length - 1
  let offset = position + (state.doc.lineAt(position).number - 1) * extra
  for (const cursor = odd.iter(); cursor.value; cursor.next()) {
    if (cursor.to > position) break
    offset += cursor.value.ending.length - usual.length
  }
  return offset
}

/** Where a position of the file's text is in the document. */
export function toDocPosition(state: EditorState, offset: number): number {
  let low = 0
  let high = state.doc.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (toFileOffset(state, middle) <= offset) low = middle
    else high = middle - 1
  }
  return low
}
