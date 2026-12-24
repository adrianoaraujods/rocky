import { Decoration } from "@codemirror/view"
import { hasUrlScheme } from "@rocky/editor"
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

/** Whether `html` is a tag that formats text, whose source is not shown. */
export function isFormatting(html: string): boolean {
  return Boolean(openingOf(html) ?? closingOf(html))
}

const VALUE = /"[^"]*"|'[^']*'|[^\s"'=<>`]+/.source
const TAG = new RegExp(
  `<[a-z][a-z\\d-]*(?:\\s+[a-z_:][\\w:.-]*(?:\\s*=\\s*(?:${VALUE}))?)*\\s*/?>`,
  "gi",
)
const ATTRIBUTE = new RegExp(
  `(\\s)([a-z_:][\\w:.-]*)(?:(\\s*=\\s*)(${VALUE}))?`,
  "gi",
)

const ENTITIES: Record<string, string> = {
  "&quot;": '"',
  "&apos;": "'",
  "&#39;": "'",
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
}

/**
 * The target of an address in HTML, when it is the path of a file from the
 * note, by the rule of `address_target` in the vault core: one for the web, a
 * part of the page or a name without an extension is none.
 */
function addressTarget(written: string): string | undefined {
  const address = written.replace(
    /&(?:quot|apos|#39|lt|gt|amp);/g,
    (entity) => ENTITIES[entity] ?? entity,
  )
  const path = address.split("#", 1)[0] ?? ""
  const name = path.slice(path.lastIndexOf("/") + 1)
  const dot = name.lastIndexOf(".")
  if (
    dot < 0 ||
    dot === name.length - 1 ||
    /^\.*$/.test(name.slice(0, dot)) ||
    /^\/|[?\n\\]/.test(path) ||
    address.trim() !== address ||
    hasUrlScheme(address)
  )
    return undefined
  // A page finds a file by its path alone, never by its name.
  return /^\.\.?\//.test(address) ? address : `./${address}`
}

const HAS_BLANK_LINE = /\n[ \t]*\r?\n/

/**
 * `html` with each tag on one line, so that a `>` at the start of one never
 * reads as a quote. Every offset stays the same.
 */
export function withWholeTags(html: string): string {
  return html.replace(TAG, (tag) =>
    HAS_BLANK_LINE.test(tag) ? tag : tag.replace(/[\r\n]/g, " "),
  )
}

/** The paths of files in the `href` and `src` of the tags in `html`. */
export function addressesIn(
  html: string,
): { from: number; to: number; url: string }[] {
  const found: { from: number; to: number; url: string }[] = []
  for (const { 0: tag, index } of html.matchAll(TAG)) {
    if (HAS_BLANK_LINE.test(tag)) continue
    for (const attribute of tag.matchAll(ATTRIBUTE)) {
      const [, blank = "", name = "", equals, value] = attribute
      if (!equals || !value || !/^(?:href|src)$/i.test(name)) continue
      const quoted = /^["']/.test(value) ? 1 : 0
      const written = value.slice(quoted, value.length - quoted)
      const url = addressTarget(written)
      const from =
        index +
        attribute.index +
        blank.length +
        name.length +
        equals.length +
        quoted
      if (url) found.push({ from, to: from + written.length, url })
    }
  }
  return found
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
