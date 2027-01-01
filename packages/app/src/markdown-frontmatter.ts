// A Markdown note's frontmatter (ADR-0031) in live preview: the properties
// panel shows it, so the editor hides its text and keeps the caret and edits
// out of it. The host says whether the panel can show it; frontmatter it
// cannot read stays in the text, to be fixed there.

import type { NoteProperties } from "@rocky/client"
import {
  type EditorState,
  type Extension,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state"
import { Decoration, EditorView } from "@codemirror/view"
import { external, guardHiddenHeader } from "@rocky/editor"

import { areHeadings } from "./frontmatter.ts"

/** The end of the frontmatter's closing line, as `rocky-core` finds it. */
function frontmatterEnd(doc: Text): number | null {
  if (doc.line(1).text.trimEnd() !== "---") return null
  const lines: string[] = []
  for (let number = 2; number <= doc.lines; number++) {
    const line = doc.line(number)
    const text = line.text.trimEnd()
    if (text === "---" || text === "...")
      return areHeadings(lines) ? null : line.to
    lines.push(text)
  }
  return null
}

/**
 * Whether the panel stands for the frontmatter. One that holds only comments
 * is an empty panel, which keeps them as properties are added.
 */
export function panelShows(read: NoteProperties): boolean {
  return read.properties.length > 0 || read.error === null
}

/** The end of the note's frontmatter, or null without one. */
export const noteHeaderEnd = ({ doc }: EditorState) => frontmatterEnd(doc)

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

/** Hides the frontmatter the panel shows. Needs `frontmatterPanel`. */
export const hideFrontmatter: Extension = [
  frontmatterField,
  EditorView.focusChangeEffect.of((_state, focusing) =>
    focusing ? null : blurred.of(null),
  ),
  guardHiddenHeader({
    end: (state) => {
      const { end, hidden } = state.field(frontmatterField, false) ?? {}
      return hidden && end !== undefined ? end : null
    },
    fromOutside: (transaction) => transaction.annotation(external) === true,
  }),
]
