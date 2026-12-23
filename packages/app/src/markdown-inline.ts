import { Decoration, type EditorView, WidgetType } from "@codemirror/view"
import {
  type ConstructProvider,
  isRevealed,
} from "codemirror-obsidian-md/editor"

import { formattingProvider } from "./markdown-html.ts"

// Small pieces of Markdown that `codemirror-obsidian-md` 0.3.0 leaves as
// source: struck text, escaped characters, underlined headings, `<br>`, the
// checkbox of a numbered task.

const hidden = Decoration.replace({})
const rawMark = Decoration.mark({ class: "rocky-raw-mark" })
const taskDone = Decoration.line({ class: "cm-obsidian-task-done" })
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

class TaskWidget extends WidgetType {
  private readonly checked: boolean

  constructor(checked: boolean) {
    super()
    this.checked = checked
  }

  eq(other: TaskWidget) {
    return this.checked === other.checked
  }

  toDOM(view: EditorView) {
    const box = view.dom.ownerDocument.createElement("input")
    box.type = "checkbox"
    box.className = "cm-obsidian-checkbox"
    box.checked = this.checked
    // The text keeps the focus, and a phone its keyboard.
    box.addEventListener("mousedown", (event) => event.preventDefault())
    box.addEventListener("click", (event) => {
      const from = view.posAtDOM(box) + 1
      const mark = view.state.sliceDoc(from - 1, from + 2)
      if (view.state.readOnly || !/^\[[ xX]\]$/.test(mark))
        return event.preventDefault()
      const insert = mark === "[ ]" ? "x" : " "
      view.dispatch({
        changes: { from, to: from + 1, insert },
        userEvent: "input",
      })
    })
    return box
  }

  ignoreEvent() {
    return true
  }
}

/** The library draws the checkbox of `- [ ]`, not of `1. [ ]`. */
export const numberedTaskProvider: ConstructProvider = {
  name: "rocky-numbered-tasks",
  types: ["listItem"],
  decorate({ from, node }, { state, revealed }) {
    if (node.type !== "listItem" || typeof node.checked !== "boolean")
      return null
    const line = state.doc.lineAt(from)
    const task = /^(\d+[.)][ \t]+)\[([ xX])\][ \t]/.exec(
      line.text.slice(from - line.from),
    )
    if (!task) return null
    const checked = task[2] !== " "
    const done = checked ? [taskDone.range(line.from)] : []
    // As the library does, by its first line and not by the items in it.
    if (revealed && isRevealed(state, from, line.to)) return done
    const box = Decoration.replace({ widget: new TaskWidget(checked) })
    const start = from + (task[1]?.length ?? 0)
    return [...done, box.range(start, from + task[0].length)]
  },
}

export const inlineExtras = [
  strikeProvider,
  escapeProvider,
  underlineProvider,
  breakProvider,
  formattingProvider,
  numberedTaskProvider,
]
