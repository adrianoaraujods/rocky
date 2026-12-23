import { Decoration } from "@codemirror/view"
import type { ConstructProvider } from "codemirror-obsidian-md/editor"

// The HTML that live preview draws (ADR-0035): a few inline tags that only
// format text. Nothing of a note is ever read as HTML by the page: a tag's name
// is looked up here, and its attributes are dropped. The rest stays as written.

const TAGS = [
  "b",
  "del",
  "em",
  "i",
  "kbd",
  "mark",
  "s",
  "small",
  "strong",
  "sub",
  "sup",
  "u",
] as const
export type FormattingTag = (typeof TAGS)[number]

const NAMES = new Map<string, FormattingTag>(TAGS.map((tag) => [tag, tag]))

const OPENING = /^<([a-z]+)(?:\s(?:"[^"]*"|'[^']*'|[^'">])*)?>/i
const CLOSING = /<\/([a-z]+)\s*>$/i

/** The formatting tag that `html` starts with. */
function openingOf(html: string) {
  const [source = "", name = ""] = OPENING.exec(html) ?? []
  const tag = source.endsWith("/>") ? undefined : NAMES.get(name.toLowerCase())
  return tag && { tag, length: source.length }
}

/** The formatting tag that `html` ends with the end of. */
function closingOf(html: string) {
  const [source = "", name = ""] = CLOSING.exec(html) ?? []
  const tag = NAMES.get(name.toLowerCase())
  return tag && { tag, length: source.length }
}

/** Whether a piece of HTML is only the start or the end of formatting. */
export function isFormatting(html: string): boolean {
  return (openingOf(html) ?? closingOf(html)) !== undefined
}

type Node = { type: string; value?: string }

/**
 * The formatting among the parts of a text: the place of each opening tag, with
 * the tag and the place of its end. An empty one is left out.
 */
export function formattingOf(
  nodes: readonly Node[],
): Map<number, { tag: FormattingTag; end: number }> {
  const found = new Map<number, { tag: FormattingTag; end: number }>()
  const open: { tag: FormattingTag; start: number }[] = []
  for (const [index, { type, value = "" }] of nodes.entries()) {
    if (type !== "html") continue
    const opening = openingOf(value)
    if (opening) {
      open.push({ tag: opening.tag, start: index })
      continue
    }
    const tag = closingOf(value)?.tag
    const at = open.findLastIndex((one) => one.tag === tag)
    const start = open[at]?.start
    if (!tag || start === undefined) continue
    open.length = at
    if (index > start + 1) found.set(start, { tag, end: index })
  }
  return found
}

/** The construct from an opening tag to its end, which the parser adds. */
export const FORMATTING = "rockyFormatting"

const hidden = Decoration.replace({})

export const formattingProvider: ConstructProvider = {
  name: "rocky-formatting",
  types: [FORMATTING],
  decorate({ from, to }, { state, revealed }) {
    // Read again: the text may have changed since the last parse.
    const source = state.sliceDoc(from, to)
    const opening = openingOf(source)
    const closing = closingOf(source)
    if (!opening || opening.tag !== closing?.tag) return null
    const start = from + opening.length
    const end = to - closing.length
    if (end <= start) return null
    const text = Decoration.mark({ tagName: opening.tag }).range(start, end)
    return revealed
      ? text
      : [hidden.range(from, start), text, hidden.range(end, to)]
  },
}
