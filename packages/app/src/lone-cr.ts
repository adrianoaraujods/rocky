import { invertedEffects } from "@codemirror/commands"
import {
  type EditorState,
  type Extension,
  MapMode,
  StateEffect,
  StateField,
  type Transaction,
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

/** Where `places` are after `transaction`. */
function follow(
  places: readonly number[],
  transaction: Transaction,
): readonly number[] {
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
  // Before a `\n`, a `\r` would make one line break of the two. From the last
  // on, as one that goes is a `\n` for the one before it.
  const doc = transaction.newDoc
  const kept: number[] = []
  for (const at of next.toReversed()) {
    if (kept.at(-1) === at + 1 || doc.sliceString(at + 1, at + 2) !== "\n")
      kept.push(at)
  }
  return kept.toReversed()
}

const loneCrs = StateField.define<readonly number[]>({
  create: () => [],
  update: follow,
})

/** Remembers the lone carriage returns of `text`, also through undo. */
export function keepLoneCrs(text: string): Extension {
  const initial = loneCrsIn(text)
  return [
    loneCrs.init(() => initial),
    invertedEffects.of((transaction) => {
      const places = transaction.startState.field(loneCrs)
      if (places.length === 0) return []
      const kept = new Set(follow(places, transaction))
      const lost = places.filter((at) => {
        const now = transaction.changes.mapPos(at, 1, MapMode.TrackAfter)
        return now === null || !kept.has(now)
      })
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
