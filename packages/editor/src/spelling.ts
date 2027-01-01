// Added by Rocky (not from Typbase).
//
// Underlines misspelled words, in Typst and Markdown notes (ADR-0044). Rocky
// checks them itself: CodeMirror turns the browser's own checking off.

import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
} from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view"
import type { TextSpan } from "@rocky/engine"

/** What tells which words are wrong; `Spelling` of `@rocky/spelling` does. */
export type SpellChecker = {
  /** Whether there is something to check words with. */
  isReady(): boolean
  /** Undefined for a word not looked up yet. */
  isWrong(word: string): boolean | undefined
  /** Looks words up, for `isWrong`. */
  check(words: readonly string[]): Promise<void>
  /** Called as what is right may have changed. */
  subscribe(listener: () => void): () => void
}

/** Finds the prose of a note: what is not code, say. */
export type ProseReader = {
  read(state: EditorState): readonly TextSpan[] | Promise<readonly TextSpan[]>
  /** What `read` goes by: while it is the same, so is the prose. */
  source(state: EditorState): unknown
}

/**
 * How long typing pauses before the text is read again. A Markdown note is
 * parsed after 250 ms, which has to come first.
 */
const PAUSE_MS = 300
/** How long to wait for more of the text to scroll into view. */
const SCROLL_MS = 50

/** A word, with the accents, apostrophes and hyphens in it. */
const WORD = /\p{L}[\p{L}\p{M}]*(?:['’‐‑-][\p{L}\p{M}]+)*/gu
/** An address, a path, a file's name, a name in code, or something numbered. */
const NOT_A_WORD = /[/\\@_#\d]|\p{L}[.:]\p{L}|\p{Ll}\p{Lu}/u
/** Marks inside a word, as in `**un**done`: neither part is one. */
const JOINED_BEFORE = /[\p{L}\p{M}](?:[*_=]|~~)+$/u
const JOINED_AFTER = /^(?:[*_=]|~~)+\p{L}/u

/** The words to check in `prose`, between `from` and `to`, with their places. */
function wordsIn(
  state: EditorState,
  prose: readonly TextSpan[],
  { from, to }: TextSpan,
): (TextSpan & { word: string })[] {
  const words: (TextSpan & { word: string })[] = []
  for (const span of prose) {
    if (span.to <= from || span.from >= to) continue
    const text = state.sliceDoc(span.from, span.to)
    for (const piece of text.matchAll(/\S+/g)) {
      if (NOT_A_WORD.test(piece[0])) continue
      for (const { 0: word, index } of piece[0].matchAll(WORD)) {
        const start = span.from + piece.index + index
        const end = start + word.length
        if (
          JOINED_BEFORE.test(state.sliceDoc(Math.max(0, start - 4), start)) ||
          JOINED_AFTER.test(state.sliceDoc(end, end + 4))
        )
          continue
        words.push({ from: start, to: end, word: word.normalize() })
      }
    }
  }
  return words
}

const setMarks = StateEffect.define<DecorationSet>()
const misspelled = Decoration.mark({ class: "cm-misspelled" })

const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setMarks)) return effect.value
    if (!transaction.docChanged) return marks
    let kept = marks.map(transaction.changes)
    // A word that was edited is another one.
    transaction.changes.iterChangedRanges((_from, _to, from, to) => {
      kept = kept.update({
        filterFrom: from,
        filterTo: to,
        filter: () => false,
      })
    })
    return kept
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** The underlined word that all of `from` to `to` is in, if there is one. */
export function misspelledAt(
  state: EditorState,
  { from, to }: TextSpan,
): TextSpan | undefined {
  let found: TextSpan | undefined
  state.field(marksField, false)?.between(from, to, (start, end) => {
    if (start <= from && to <= end) found = { from: start, to: end }
  })
  return found
}

/**
 * Underlines the words on screen that `checker` calls wrong, but for the one
 * being typed.
 */
export function spelling(checker: SpellChecker, prose: ProseReader): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      private readonly view: EditorView
      private readonly unsubscribe: () => void
      private timer: ReturnType<typeof setTimeout> | undefined
      private destroyed = false
      /** The prose that was read last, and what it was read from. */
      private last: { source: unknown; spans: readonly TextSpan[] } | null =
        null
      /** Where the user types, until the caret leaves the word. */
      private typing: number | null = null

      constructor(view: EditorView) {
        this.view = view
        this.unsubscribe = checker.subscribe(() => this.changed())
        this.schedule(0)
      }

      update(update: ViewUpdate) {
        const { head } = update.state.selection.main
        if (update.docChanged) {
          const typed = update.transactions.some(
            (transaction) =>
              transaction.isUserEvent("input.type") ||
              transaction.isUserEvent("delete"),
          )
          if (typed) this.typing = head
          else if (this.typing !== null)
            this.typing = update.changes.mapPos(this.typing)
          this.schedule(PAUSE_MS)
          return
        }
        if (
          this.typing !== null &&
          (!update.view.hasFocus || !this.isInTypedWord(head))
        ) {
          this.typing = null
          this.schedule(0)
        } else if (update.viewportChanged && this.timer === undefined)
          this.schedule(SCROLL_MS)
      }

      destroy() {
        this.destroyed = true
        clearTimeout(this.timer)
        this.unsubscribe()
      }

      private isInTypedWord(head: number): boolean {
        const typing = this.typing ?? head
        const between = this.view.state.sliceDoc(
          Math.min(typing, head),
          Math.max(typing, head),
        )
        return /^[\p{L}\p{M}'’‐‑-]*$/u.test(between)
      }

      /** Other languages: what is known of the words shows without a wait. */
      private changed() {
        if (!checker.isReady()) this.show(Decoration.none)
        else if (
          this.last &&
          this.last.source === prose.source(this.view.state)
        )
          this.draw(this.last.spans)
        this.schedule(0)
      }

      private schedule(wait: number) {
        clearTimeout(this.timer)
        this.timer = setTimeout(() => {
          this.timer = undefined
          this.run().catch(() => {
            // The engine crashed, which the note says; the next edit reads on.
          })
        }, wait)
      }

      private async run() {
        if (!checker.isReady()) return
        const { state } = this.view
        const source = prose.source(state)
        const spans =
          this.last && this.last.source === source
            ? this.last.spans
            : await prose.read(state)
        // After an edit, this runs again.
        if (this.destroyed || this.view.state.doc !== state.doc) return
        this.last = { source, spans }
        const words = wordsIn(this.view.state, spans, this.view.viewport)
        const unknown = words
          .map(({ word }) => word)
          .filter((word) => checker.isWrong(word) === undefined)
        if (unknown.length > 0) {
          await checker.check([...new Set(unknown)])
          if (this.destroyed || this.view.state.doc !== state.doc) return
        }
        this.draw(spans)
      }

      private draw(spans: readonly TextSpan[]) {
        const { state, viewport } = this.view
        const { typing } = this
        const marks: Range<Decoration>[] = []
        for (const { from, to, word } of wordsIn(state, spans, viewport)) {
          if (typing !== null && from <= typing && typing <= to) continue
          if (checker.isWrong(word)) marks.push(misspelled.range(from, to))
        }
        this.show(Decoration.set(marks, true))
      }

      private show(marks: DecorationSet) {
        // `RangeSet.eq` takes some different sets for the same.
        if (marks.size === 0 && this.view.state.field(marksField).size === 0)
          return
        this.view.dispatch({ effects: setMarks.of(marks) })
      }
    },
  )
  return [
    marksField,
    plugin,
    EditorView.baseTheme({
      ".cm-misspelled": {
        textDecoration:
          "underline wavy var(--typst-color-danger, var(--destructive, red)) 1px",
        textUnderlineOffset: "3px",
        // Not through letters that go below the line.
        textDecorationSkipInk: "none",
      },
    }),
  ]
}
