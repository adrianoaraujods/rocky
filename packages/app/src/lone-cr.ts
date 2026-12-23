import { invertedEffects } from "@codemirror/commands"
import {
  type EditorState,
  type Extension,
  MapMode,
  StateEffect,
  StateField,
} from "@codemirror/state"

/**
 * Lines that end with a carriage return alone, as Markdown allows. The
 * editor breaks lines at `\n` only, so it holds these as `\n`, one character
 * too, and remembers where they are: what is saved keeps them.
 */

/** `text` as the editor holds it. */
export function withLineFeeds(text: string): string {
  return text.replace(/\r(?!\n)/g, "\n")
}

function loneCrsIn(text: string): number[] {
  return Array.from(text.matchAll(/\r(?!\n)/g), (found) => found.index)
}

const setLoneCrs = StateEffect.define<readonly number[]>()
const restoreLoneCrs = StateEffect.define<readonly number[]>({
  map: (places, changes) => places.map((at) => changes.mapPos(at, 1)),
})

const loneCrs = StateField.define<readonly number[]>({
  create: () => [],
  update(places, transaction) {
    let next = places
    if (transaction.docChanged && places.length > 0)
      next = places.flatMap(
        (at) => transaction.changes.mapPos(at, 1, MapMode.TrackAfter) ?? [],
      )
    for (const effect of transaction.effects) {
      if (effect.is(setLoneCrs)) next = effect.value
      if (effect.is(restoreLoneCrs))
        next = [...next, ...effect.value].toSorted((a, b) => a - b)
    }
    if (next.length === 0 || next === places) return next
    // Before a new `\n`, a `\r` would make one line break of the two.
    const doc = transaction.newDoc
    const kept = new Set(next)
    return next.filter(
      (at) => kept.has(at + 1) || doc.sliceString(at + 1, at + 2) !== "\n",
    )
  },
})

/** Remembers the lone carriage returns of `text`, also through undo. */
export function keepLoneCrs(text: string): Extension {
  const places = loneCrsIn(text)
  return [
    loneCrs.init(() => places),
    invertedEffects.of((transaction) => {
      const lost = transaction.startState
        .field(loneCrs)
        .filter(
          (at) =>
            transaction.changes.mapPos(at, 1, MapMode.TrackAfter) === null,
        )
      return lost.length > 0 ? [restoreLoneCrs.of(lost)] : []
    }),
  ]
}

/** Replaces what is remembered, with the whole text by `text`. */
export function resetLoneCrs(text: string): StateEffect<unknown> {
  return setLoneCrs.of(loneCrsIn(text))
}

/** The text of `state` as it is saved. */
export function savedText(state: EditorState): string {
  const text = state.doc.toString()
  let saved = ""
  let from = 0
  for (const at of state.field(loneCrs, false) ?? []) {
    saved += `${text.slice(from, at)}\r`
    from = at + 1
  }
  return saved + text.slice(from)
}
