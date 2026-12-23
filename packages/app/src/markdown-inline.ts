import { Decoration, type EditorView, WidgetType } from "@codemirror/view"
import type { ConstructProvider } from "codemirror-obsidian-md/editor"

// Small pieces of Markdown that `codemirror-obsidian-md` 0.3.0 leaves as
// source: struck text, escaped characters, underlined headings, `<br>`.

const hidden = Decoration.replace({})
const rawMark = Decoration.mark({ class: "rocky-raw-mark" })
const struck = Decoration.mark({ tagName: "del" })

class BreakWidget extends WidgetType {
  eq() {
    return true
  }

  toDOM(view: EditorView) {
    return view.dom.ownerDocument.createElement("br")
  }

  ignoreEvent() {
    return false
  }
}

const lineBreak = Decoration.replace({ widget: new BreakWidget() })

export const strikeProvider: ConstructProvider = {
  name: "rocky-strike",
  types: ["delete"],
  decorate({ from, to }, { state, revealed }) {
    const marks = state.sliceDoc(from, from + 2) === "~~" ? 2 : 1
    if (to - from <= 2 * marks) return null
    const text = struck.range(from + marks, to - marks)
    return revealed
      ? text
      : [hidden.range(from, from + marks), text, hidden.range(to - marks, to)]
  },
}

export const escapeProvider: ConstructProvider = {
  name: "rocky-escapes",
  types: ["escape"],
  decorate: ({ from, to }, { revealed }) =>
    revealed || to - from < 2 ? null : hidden.range(from, from + 1),
}

/** The line of `=` or `-` that makes a heading of the text above it. */
export const underlineProvider: ConstructProvider = {
  name: "rocky-heading-underlines",
  types: ["heading"],
  decorate({ from, to }, { state, revealed }) {
    const line = state.doc.lineAt(to)
    if (line.from <= from) return null
    const underline = /(?:=+|-+)[ \t]*$/.exec(state.sliceDoc(line.from, to))
    if (!underline) return null
    return (revealed ? rawMark : hidden).range(line.from + underline.index, to)
  },
}

export const breakProvider: ConstructProvider = {
  name: "rocky-line-breaks",
  types: ["html"],
  decorate: ({ from, to }, { state, revealed }) =>
    !revealed && /^<br\s*\/?>$/i.test(state.sliceDoc(from, to))
      ? lineBreak.range(from, to)
      : null,
}

export const inlineExtras = [
  strikeProvider,
  escapeProvider,
  underlineProvider,
  breakProvider,
]
