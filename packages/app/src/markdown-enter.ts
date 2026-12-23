import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown"
import { syntaxTree } from "@codemirror/language"
import {
  ChangeSet,
  EditorSelection,
  type EditorState,
  type StateCommand,
  type Transaction,
} from "@codemirror/state"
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

/**
 * An empty item ends its list at once, as in Obsidian, instead of first putting
 * a blank line above itself.
 */
const continueMarkup = insertNewlineContinueMarkupCommand({
  nonTightLists: false,
})

const NUMBERED_TASK = /^(\d+[.)][ \t]+)(\[[ xX]\][ \t]+)/
/** Up to the text of a numbered item, which a new one ends with. */
const NEW_NUMBER = /^[ \t>]*\d+[.)][ \t]+$/

function startsItem(state: EditorState, at: number): boolean {
  const around = syntaxTree(state).resolveInner(at, 1)
  for (let node = around; node.parent; node = node.parent)
    if (node.name === "ListItem" && node.from === at) return true
  return false
}

/**
 * The language's command goes on with the box of `- [ ]`, but takes the one of
 * `1. [ ]` for text: it adds no box to the next item, and no such item is empty.
 */
const continueTask: StateCommand = ({ state, dispatch }) => {
  const { main, ranges } = state.selection
  if (!main.empty || ranges.length > 1 || state.readOnly) return false
  const line = state.doc.lineAt(main.head)

  // The items the cursor is in, from the inside out.
  const items: { from: number; task: RegExpExecArray | null }[] = []
  const around = syntaxTree(state).resolveInner(main.head, -1)
  for (let node = around; node.parent; node = node.parent) {
    if (node.name === "FencedCode") return false
    if (node.name !== "ListItem") continue
    const text = state.sliceDoc(node.from, state.doc.lineAt(node.from).to)
    items.push({ from: node.from, task: NUMBERED_TASK.exec(text) })
  }
  const [item, outer] = items
  if (!item || !items.some(({ task }) => task)) return false

  let before = state
  let removed = state.changes()
  // The item that the new one comes after.
  let source: typeof outer = item
  if (item.from >= line.from) {
    const rest = state.sliceDoc(item.from, line.to)
    if (/^(?:[-*+]|\d+[.)])(?:[ \t]+\[[ xX]\])?[ \t]*$/.test(rest))
      source = outer
    if (item.task) {
      const box = item.from + (item.task[1]?.length ?? 0)
      const text = item.from + item.task[0].length
      if (main.head < text) return false
      if (source !== item) {
        // Without its box the item is empty for the command too.
        let update = state.update({ changes: { from: box, to: line.to } })
        // Right under text it is then no item, but `- [ ]` is, which the
        // command knows.
        if (!startsItem(update.state, item.from))
          update = state.update({
            changes: { from: item.from, to: line.to, insert: "- [ ] " },
            selection: { anchor: item.from + 6 },
          })
        before = update.state
        removed = update.changes
      }
    }
  }

  let result: Transaction | undefined
  const done = continueMarkup({
    state: before,
    dispatch: (transaction) => {
      result = transaction
    },
  })
  if (!done || !result) return false
  const { head } = result.newSelection.main
  const start = result.newDoc.lineAt(head).from
  const isNew = NEW_NUMBER.test(result.newDoc.sliceString(start, head))
  const box = source?.task && isNew ? "[ ] " : ""
  const added = ChangeSet.of({ from: head, insert: box }, result.newDoc.length)
  dispatch(
    state.update({
      changes: removed.compose(result.changes).compose(added),
      selection: EditorSelection.cursor(head + box.length),
      scrollIntoView: true,
      userEvent: "input",
    }),
  )
  return true
}

/** Enter in lists and quotes. */
export const markupEnter = keymap.of([
  { key: "Enter", run: leaveQuote },
  { key: "Enter", run: continueTask },
  { key: "Enter", run: continueMarkup },
])
