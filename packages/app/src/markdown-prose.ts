import type { ProseReader } from "@rocky/editor"
import type { TextSpan } from "@rocky/engine"
import { type Construct, constructsField } from "codemirror-obsidian-md/editor"

/** What a paragraph's text can have that is not its own words. */
const MARKERS = /^\[![^\]\n]*\]|&#?\w+;/g

/** The texts in a table, whose place its node counts from another start. */
function textsIn(table: Construct): TextSpan[] {
  const start = table.node.position?.start.offset ?? 0
  const texts: TextSpan[] = []
  const visit = (node: Construct["node"]) => {
    if (node.type === "text" && node.position) {
      const { start: first, end } = node.position
      texts.push({
        from: table.from + (first.offset ?? 0) - start,
        to: table.from + (end.offset ?? 0) - start,
      })
    }
    if ("children" in node) node.children?.forEach(visit)
  }
  visit(table.node)
  return texts
}

/** `span` without the parts of `cuts` that are in it; they are in order. */
function without(span: TextSpan, cuts: readonly TextSpan[]): TextSpan[] {
  const parts: TextSpan[] = []
  let { from } = span
  for (const cut of cuts) {
    if (cut.from > from) parts.push({ from, to: cut.from })
    from = Math.max(from, cut.to)
  }
  if (from < span.to) parts.push({ from, to: span.to })
  return parts
}

/**
 * The prose of a Markdown note, whose spelling is checked: its texts, by the
 * tree that live preview draws. Code, maths, targets of links, HTML, comments
 * and properties are no texts there.
 */
export const markdownProse: ProseReader = {
  source: (state) => state.field(constructsField),
  read(state) {
    const spans: TextSpan[] = []
    const blockIds: TextSpan[] = []
    for (const construct of state.field(constructsField)) {
      const { type, from, to } = construct
      if (type === "text") spans.push({ from, to })
      else if (type === "table") spans.push(...textsIn(construct))
      // `^[A footnote]` holds its text itself.
      else if (type === "obsidianFootnote")
        spans.push({ from: from + 2, to: to - 1 })
      // It is part of the paragraph's text.
      else if (type === "blockId") blockIds.push({ from, to })
    }
    return spans
      .filter(({ from, to }) => from < to)
      .toSorted((a, b) => a.from - b.from)
      .flatMap((span) =>
        without(span, [
          ...[...state.sliceDoc(span.from, span.to).matchAll(MARKERS)].map(
            ({ 0: marker, index }) => ({
              from: span.from + index,
              to: span.from + index + marker.length,
            }),
          ),
          // At the end of the text.
          ...blockIds.filter(
            ({ from, to }) => from >= span.from && to <= span.to,
          ),
        ]),
      )
  },
}
