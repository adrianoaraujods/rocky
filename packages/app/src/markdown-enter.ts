import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown"
import { syntaxTree } from "@codemirror/language"
import { EditorSelection } from "@codemirror/state"
import { type Command, keymap } from "@codemirror/view"
import { constructsField } from "codemirror-obsidian-md/editor"

/** A line with nothing after its last `>`, and what is before that. */
const EMPTY_QUOTE = /^((?:[ \t]*(?:>|[-*+]|\d+[.)]))*[ \t]*)>[ \t]*$/

/** Blocks that an empty line is part of. */
const BLANK_LINES = new Set(["FencedCode", "CommentBlock", "HTMLBlock"])

/**
 * An empty line of a quote or callout leaves it at once, one level at a time,
 * as an empty item leaves its list. A blank line goes above, since text right
 * under a quote's own is still part of it.
 */
const leaveQuote: Command = (view) => {
  const { state } = view
  const { main, ranges } = state.selection
  if (!main.empty || ranges.length > 1 || state.readOnly) return false
  const line = state.doc.lineAt(main.head)
  const outer = EMPTY_QUOTE.exec(line.text)?.[1]
  if (outer === undefined || main.head <= line.from + outer.length) return false

  let quote = null
  const around = syntaxTree(state).resolveInner(main.head, -1)
  for (let node = around; node.parent; node = node.parent) {
    if (BLANK_LINES.has(node.name)) return false
    if (node.name === "Blockquote") quote ??= node
  }
  if (!quote) return false
  const inside = state
    .field(constructsField, false)
    ?.some(
      ({ type, from, to }) =>
        type === "math" && from < line.from && to > line.to,
    )
  if (inside) return false

  const marker = { from: line.from + outer.length, to: line.to }
  let above = ""
  if (quote.from < line.from) {
    const previous = state.doc.line(line.number - 1).text
    const blank = EMPTY_QUOTE.exec(previous)?.[1]
    // The language's own command makes this the blank line.
    if (blank?.length === outer.length) return false
    if (blank === undefined) above = outer.trimEnd() + state.lineBreak
  }
  view.dispatch({
    changes: [{ from: line.from, insert: above }, marker],
    selection: EditorSelection.cursor(marker.from + above.length),
    scrollIntoView: true,
    userEvent: "input",
  })
  return true
}

/** Enter in lists and quotes. */
export const markupEnter = keymap.of([
  { key: "Enter", run: leaveQuote },
  {
    key: "Enter",
    // An empty item ends its list at once, as in Obsidian, instead of
    // first putting a blank line above itself.
    run: insertNewlineContinueMarkupCommand({ nonTightLists: false }),
  },
])
