// Modified by Rocky from Typbase (Apache-2.0), commit ddc758b.
//
// Typbase built the token marks synchronously from the engine on every
// transaction. Rocky's engine answers asynchronously from a Web Worker
// (ADR-0015), so the marks are requested on each edit, mapped through edits
// until the answer arrives, and an answer for an older document is dropped.

import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state"
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view"
import type { Engine, Highlight } from "@rocky/engine"

const setHighlights = StateEffect.define<DecorationSet>()

/** The marks, and the text they were made for. */
type Highlighted = { marks: DecorationSet; doc?: Text }

const highlightField = StateField.define<Highlighted>({
  create: () => ({ marks: Decoration.none }),
  update(highlighted, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setHighlights))
        return { marks: effect.value, doc: transaction.newDoc }
    return transaction.docChanged
      ? { marks: highlighted.marks.map(transaction.changes) }
      : highlighted
  },
  provide: (field) => EditorView.decorations.from(field, ({ marks }) => marks),
})

/** The engine's tokens of a note's text, unless it has yet to answer. */
export function typstTokens(state: EditorState): Highlight[] | undefined {
  const { marks, doc } = state.field(highlightField, false) ?? {}
  if (!marks || doc !== state.doc) return undefined
  const tokens: Highlight[] = []
  for (const at = marks.iter(); at.value; at.next()) {
    const { class: tag } = at.value.spec as { class: string }
    tokens.push({ from: at.from, to: at.to, tag })
  }
  return tokens
}

const requesters = new WeakMap<
  EditorView,
  { whenRead(act: () => void): void }
>()

/**
 * Runs `act` with the tokens of the text in `view`, at once when they are
 * known. It gets none when the engine cannot tell.
 */
export function withTypstTokens(
  view: EditorView,
  act: (tokens: Highlight[] | undefined) => void,
): void {
  const tokens = typstTokens(view.state)
  const requester = requesters.get(view)
  if (tokens || !requester) act(tokens)
  else requester.whenRead(() => act(typstTokens(view.state)))
}

const marks = new Map<string, Decoration>()

function markFor(tag: string): Decoration {
  let mark = marks.get(tag)
  if (!mark) {
    mark = Decoration.mark({ class: tag })
    marks.set(tag, mark)
  }
  return mark
}

function decorations(tokens: Highlight[], length: number): DecorationSet {
  const ranges: Range<Decoration>[] = []
  for (const { from, to, tag } of tokens)
    if (from < to && to <= length) ranges.push(markFor(tag).range(from, to))
  // Sorting by start keeps outer spans (`typ-code`, `typ-equation`) around
  // the tokens inside them: equal starts put the wider range first.
  ranges.sort((a, b) => a.from - b.from || b.to - a.to)
  return Decoration.set(ranges)
}

/**
 * Typst syntax highlighting from the engine: token classes such as
 * `typ-func` and `typ-heading`, styled by `theme.css`.
 */
export function typstSyntaxHighlighting(
  engine: Engine,
  path: string,
  onError: (error: unknown) => void,
): Extension {
  const requester = ViewPlugin.fromClass(
    class {
      private running = false
      private queued = false
      private destroyed = false
      private readonly view: EditorView
      private waiting: (() => void)[] = []

      constructor(view: EditorView) {
        this.view = view
        requesters.set(view, this)
        void this.request()
      }

      update(update: ViewUpdate) {
        if (!update.docChanged) return
        if (this.running) this.queued = true
        else void this.request()
      }

      whenRead(act: () => void) {
        this.waiting.push(act)
        if (!this.running) void this.request()
      }

      private async request() {
        this.running = true
        const doc = this.view.state.doc
        try {
          const tokens = await engine.highlight({ path, text: doc.toString() })
          if (this.destroyed || this.view.state.doc !== doc) return
          this.view.dispatch({
            effects: setHighlights.of(decorations(tokens, doc.length)),
          })
        } catch (error) {
          if (!this.destroyed) onError(error)
        } finally {
          this.running = false
          if (this.queued && !this.destroyed) {
            this.queued = false
            void this.request()
          } else if (!this.destroyed)
            for (const act of this.waiting.splice(0)) act()
        }
      }

      destroy() {
        this.destroyed = true
      }
    },
  )

  return [highlightField, requester]
}

/** Appends `text` to `into`, with spans between backticks as `<code>`. */
export function parseBackticks(text: string, into: HTMLElement): void {
  into.append(
    ...text.split("`").map((part, index) => {
      if (index % 2 === 0) return document.createTextNode(part)
      const code = document.createElement("code")
      code.textContent = part
      return code
    }),
  )
}
