// Added by Rocky (not from Typbase).
//
// A note's properties header (ADR-0020): YAML between a first line `/*---`
// and the first later line that is `---*/`, trailing whitespace allowed on
// both. The host reads the YAML (`rocky-core`) and shows it in a panel; the
// editor only has to know where the header is, to hide it.

import { type EditorState, type Text, StateField } from "@codemirror/state"

const OPEN = "/*---"
const CLOSE = "---*/"

/** The offset just past the header's closing line, when `doc` has one. */
function headerEnd(doc: Text): number | null {
  if (doc.line(1).text.trimEnd() !== OPEN) return null
  for (let number = 2; number <= doc.lines; number++) {
    const line = doc.line(number)
    const text = line.text.trimEnd()
    if (text === CLOSE) return line.from + text.length
  }
  return null
}

/** Where the properties header ends, or `null` without a closed one. */
export const propertiesHeaderField = StateField.define<number | null>({
  create: (state) => headerEnd(state.doc),
  update: (end, transaction) =>
    transaction.docChanged ? headerEnd(transaction.newDoc) : end,
})

/** The end of the note's properties header, or `null` without one. */
export function propertiesHeaderEnd(state: EditorState): number | null {
  return state.field(propertiesHeaderField, false) ?? null
}
