import {
  blockIdParser,
  type Construct,
  type NoteParser,
} from "codemirror-obsidian-md/editor"
import remarkGfm from "remark-gfm"
import remarkMath from "remark-math"
import { remarkObsidianMd } from "remark-obsidian-md/syntax"
import remarkParse from "remark-parse"
import { type Processor, unified } from "unified"

import { frontmatterLength } from "./frontmatter.ts"
import { lineComments } from "./markdown-comments.ts"
import {
  addressesIn,
  FORMATTING,
  formattingOf,
  isFormatting,
  withWholeTags,
} from "./markdown-html.ts"
import { longHighlights, placeInHighlight } from "./markdown-highlights.ts"
import { obsidianMaths, readingMathsOf } from "./markdown-maths.ts"
import {
  nextNote,
  PIECES,
  type PieceSizes,
  readInPieces,
} from "./markdown-pieces.ts"

/** Adds what Rocky reads itself to the library's syntax. */
function useSyntax(this: Processor, ...syntaxes: object[]) {
  const data = this.data() as { micromarkExtensions?: unknown[] }
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), ...syntaxes]
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath, { singleDollarTextMath: false })
  .use(remarkObsidianMd)
  .use(useSyntax, obsidianMaths, longHighlights, lineComments)
  .freeze()

function parse(text: string) {
  readingMathsOf(text)
  return processor.parse(text)
}

/** The size of an image, after the last pipe of what it says. */
export const IMAGE_SIZE = /(?:^|\|)\d+(?:x\d+)?$/i

/** Everything a backslash takes the meaning from. */
const ESCAPE = /\\[!-/:-@[-`{-~]/g

type Table = Extract<Construct["node"], { type: "table" }>
type TableRow = Table["children"][number]

/** Parses one table's source, for a cell edited since the note's last parse. */
export function parseTableRow(source: string): TableRow | undefined {
  const [table] = parse(source).children
  if (table?.type !== "table") return undefined
  linkCells(source, 0, table, htmlReader(source, []))
  return table.children[0]
}

/** The definitions of a note, for the links in its tables. */
function resolveCellLinks(
  table: Construct["node"],
  definitions: Map<string, string>,
) {
  const pending: Construct["node"][] = [table]
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (!("children" in node) || !node.children) continue
    for (const [index, child] of node.children.entries()) {
      const url =
        child.type === "linkReference" && definitions.get(child.identifier)
      if (url)
        node.children[index] = { type: "link", url, children: child.children }
      pending.push(node.children[index] ?? child)
    }
  }
}

/** The links that name a definition, as links to what it says. */
function resolveReferences(constructs: Construct[]): Construct[] {
  const definitions = new Map<string, string>()
  for (const { node } of constructs) {
    // The first of the note wins.
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node.url)
  }
  if (definitions.size === 0) return constructs
  return constructs.map((construct) => {
    const { node } = construct
    if (node.type === "table") resolveCellLinks(node, definitions)
    if (node.type !== "linkReference") return construct
    const url = definitions.get(node.identifier)
    if (url === undefined) return construct
    return {
      ...construct,
      type: "link",
      node: { type: "link", url, children: node.children },
    }
  })
}

export type Footnote = {
  /** Its place among the note's footnotes, by where each is first named. */
  number: number
  /** What it says, as Markdown; none when nothing defines it. */
  source: string | undefined
  /** The note's definitions, which what it says may name. */
  definitions: string
}

const footnotes = new WeakMap<Construct["node"], Footnote>()

/** The footnote a construct of a parsed note names or defines. */
export function footnoteOf(node: Construct["node"]): Footnote | undefined {
  return footnotes.get(node)
}

/**
 * The source of a part of a note as a note of its own: without the quote marks
 * or the indentation that the lines after its first have from what it is in.
 */
export function sourceOf(
  text: string,
  { from, to }: { from: number; to: number },
): string {
  const source = text.slice(from, to)
  const lead = text.slice(text.lastIndexOf("\n", from - 1) + 1, from)
  const quotes = lead.split(">").length - 1
  if (quotes > 0)
    return source.replace(
      new RegExp(`(\\n)(?:[ \\t]*>[ \\t]?){1,${quotes}}`, "g"),
      "$1",
    )
  return /^[ \t]+$/.test(lead) ? source.replaceAll(`\n${lead}`, "\n") : source
}

/** The definitions of a note's links and footnotes, as Markdown. */
export function definitionsOf(
  text: string,
  constructs: readonly Construct[],
): string {
  return constructs
    .filter(
      ({ type }) => type === "definition" || type === "footnoteDefinition",
    )
    .map((construct) => sourceOf(text, construct))
    .join("\n\n")
}

/** The nodes that name a footnote, in tables too. */
function footnoteNodes(constructs: readonly Construct[]) {
  const found: Construct["node"][] = []
  const visit = (node: Construct["node"]) => {
    if (node.type === "obsidianFootnote" || node.type === "footnoteReference")
      found.push(node)
    else if ("children" in node) node.children?.forEach(visit)
  }
  for (const { node } of constructs)
    if (node.type === "table") visit(node)
    else if (
      node.type === "obsidianFootnote" ||
      node.type === "footnoteReference"
    )
      found.push(node)
  return found
}

function numberFootnotes(text: string, constructs: readonly Construct[]) {
  const nodes = footnoteNodes(constructs)
  if (nodes.length === 0) return
  const all = definitionsOf(text, constructs)
  const definitions = new Map<string, string>()
  for (const construct of constructs) {
    const { node } = construct
    if (
      node.type === "footnoteDefinition" &&
      !definitions.has(node.identifier)
    ) {
      const source = sourceOf(text, construct).replace(
        /^\[\^[^\]]*\]:[ \t]*/,
        "",
      )
      // The lines after the first are indented to be part of it.
      definitions.set(
        node.identifier,
        source.replace(/(\r?\n)(?: {4}|\t)/g, "$1"),
      )
    }
  }
  let count = 0
  const named = new Map<string, Footnote>()
  for (const node of nodes) {
    if (node.type === "obsidianFootnote")
      footnotes.set(node, {
        number: ++count,
        source: node.value,
        definitions: all,
      })
    else if (node.type === "footnoteReference") {
      const known = named.get(node.identifier) ?? {
        number: ++count,
        source: definitions.get(node.identifier),
        definitions: all,
      }
      named.set(node.identifier, known)
      footnotes.set(node, known)
    }
  }
  for (const { node } of constructs) {
    const known =
      node.type === "footnoteDefinition" && named.get(node.identifier)
    if (known) footnotes.set(node, known)
  }
}

/** Where a tag or a comment starts, but not a link's `<destination>`. */
const TAG_START = /(\]\(\s*<|^ {0,3}\[[^\]\n]+\]:[ \t]*<)|<(?=[a-z/!?])/gim
/** In place of the `<` of a tag, so that what is in the HTML is parsed. */
const NOT_A_TAG = "\uE000"
/** In place of a comment before some text: a character of a word. */
const HIDDEN = "\uE001"

/** A comment that starts with a definition, which cannot be right under text. */
const DEFINITION_FIRST = /^<!--(?=[ \t]*\r?\n {0,3}\[[^\]]+\]:)/

/** A definition, which the parser takes for text right under some. */
const DEFINITION =
  /^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<[^>\n]*>|\S+)[ \t]*(?:["'(].*)?$/

/** A name of a definition, or a text with some, to compare as the parser does. */
const folded = (text: string) =>
  text.toLowerCase().toUpperCase().replace(/\s+/g, " ")

function restoreTags(node: Construct["node"]) {
  if ("value" in node && typeof node.value === "string")
    node.value = node.value.replaceAll(NOT_A_TAG, "<")
  if ("alt" in node && node.alt) node.alt = node.alt.replaceAll(NOT_A_TAG, "<")
  if ("url" in node && node.url) node.url = node.url.replaceAll(NOT_A_TAG, "<")
  if ("children" in node) node.children?.forEach(restoreTags)
}

/** A link in HTML as a plain one: what it names is not shown there. */
function plainLink(node: Construct["node"]): Construct["node"] | null {
  switch (node.type) {
    case "wikiLink":
    case "link":
      return node
    case "embed":
      return { type: "wikiLink", value: (node.value ?? "").split(/\\?\|/)[0] }
    case "image": {
      const value = (node.alt ?? "").replace(IMAGE_SIZE, "")
      return {
        type: "link",
        url: node.url,
        children: [{ type: "text", value }],
      }
    }
    default:
      return null
  }
}

/** A part of a note without what its quote and list give each of its lines. */
function withoutPrefixes(text: string, from: number, to: number) {
  const lead = text.slice(text.lastIndexOf("\n", from - 1) + 1, from)
  const inner = lead.slice(lead.lastIndexOf(">") + 1)
  const quotes = lead.split(">").length - 1
  // A space after a quote mark is part of it.
  const indent = Math.max(inner.length - (quotes ? 1 : 0), 0)
  const cuts: { at: number; removed: number }[] = []
  let removed = 0
  const source = text
    .slice(from, to)
    .replace(
      new RegExp(
        `\\n((?:[ \\t]*>[ \\t]?){0,${quotes}}[ \\t]{0,${indent}})`,
        "g",
      ),
      (_all, prefix: string, index: number) => {
        cuts.push({
          at: index + 1 - removed,
          removed: (removed += prefix.length),
        })
        return "\n"
      },
    )
  return {
    source,
    /** Where a place in `source` is in the note. */
    place: (at: number) =>
      from + at + (cuts.findLast((cut) => cut.at <= at)?.removed ?? 0),
  }
}

/** What an address in HTML is not looked for in. */
const HOLDS_NO_TAGS = new Set([
  "code",
  "inlineCode",
  "math",
  "inlineMath",
  "obsidianComment",
  "wikiLink",
  "embed",
])

/** A link in some HTML, with its place in the note. */
type HtmlLink = { from: number; to: number; node: Construct["node"] }
type HtmlReader = (html: { from: number; to: number }) => HtmlLink[]

/**
 * Reads the links in a note's HTML, comments too, which the parser takes as it
 * is. The vault core counts them, and a rename rewrites them (ADR-0035).
 */
function htmlReader(text: string, constructs: Construct[]): HtmlReader {
  const definitions = constructs.flatMap((construct) =>
    construct.node.type === "definition"
      ? {
          name: folded(construct.node.identifier),
          source: sourceOf(text, construct),
        }
      : [],
  )
  return ({ from, to }) => {
    const html = text.slice(from, to)
    if (!/\[|(?:href|src)\s*=/i.test(html)) return []
    const words = folded(html)
    const named = definitions.filter(({ name }) => words.includes(name))
    if (!/\[\[|\]\(|\]:|(?:href|src)\s*=/i.test(html) && named.length === 0)
      return []
    const { source, place } = withoutPrefixes(text, from, to)
    // The first definition wins, and the note's own goes before the HTML's.
    const own = named.map((one) => `${one.source}\n\n`).join("")
    const parsed =
      own +
      withWholeTags(source)
        .replace(DEFINITION_FIRST, "    ")
        .replace(TAG_START, (all, link?: string) => (link ? all : NOT_A_TAG))
    const inside = readBlocks(parsed, 0, true).constructs.map((one) => ({
      ...one,
      from: one.from - own.length,
      to: one.to - own.length,
    }))
    const links = resolveReferences(inside).flatMap((construct) => {
      if (construct.from < 0) return []
      // Not an address on its own, as in `href="https://…"`.
      if (!/^!?\[/.test(source.slice(construct.from, construct.to))) return []
      const lineStart = source.lastIndexOf("\n", construct.from - 1) + 1
      const [line = ""] = source.slice(lineStart).split(/\r?\n/, 1)
      if (
        !source.slice(lineStart, construct.from).trim() &&
        DEFINITION.test(line)
      )
        return []
      const node = plainLink(construct.node)
      if (!node) return []
      restoreTags(node)
      // It counts from the start of what was parsed.
      delete node.position
      return { from: construct.from, to: construct.to, node }
    })
    const addresses = addressesIn(source).filter(
      (address) =>
        !inside.some(
          (one) =>
            HOLDS_NO_TAGS.has(one.type) &&
            one.from <= address.from &&
            one.to >= address.to,
        ),
    )
    return [
      ...links,
      ...addresses.map(({ from: start, to: end, url }) => ({
        from: start,
        to: end,
        node: {
          type: "link" as const,
          url,
          children: [
            { type: "text" as const, value: source.slice(start, end) },
          ],
        },
      })),
    ]
      .map((link) => ({ ...link, from: place(link.from), to: place(link.to) }))
      .toSorted((a, b) => a.from - b.from)
  }
}

/** The links in the HTML of a note's text. */
function linksInHtml(constructs: Construct[], read: HtmlReader): Construct[] {
  return constructs
    .filter(({ type }) => type === "html")
    .flatMap(read)
    .map((link) => ({ type: link.node.type, ...link }))
}

/**
 * Puts the links in the HTML of a table's cells between the rest of its source,
 * as a table draws what it is given. A tag that formats text is not shown.
 */
function linkCells(
  text: string,
  offset: number,
  node: Construct["node"],
  read: HtmlReader,
) {
  if (!("children" in node) || !node.children) return
  const children: Construct["node"][] = node.children
  const linked = children.flatMap((child) => {
    linkCells(text, offset, child, read)
    if (child.type !== "html" || !child.position || isFormatting(child.value))
      return child
    let at = (child.position.start.offset ?? 0) + offset
    const end = (child.position.end.offset ?? 0) + offset
    // Over several lines of a quote or a list, it is not as in the text.
    if (text.slice(at, end) !== child.value) return child
    const parts: Construct["node"][] = []
    const source = (to: number) => {
      if (to > at) parts.push({ type: "html", value: text.slice(at, to) })
    }
    for (const { from, to, node: link } of read({ from: at, to: end })) {
      if (from < at) continue
      source(from)
      parts.push(link)
      at = to
    }
    if (parts.length === 0) return child
    source(end)
    return parts
  })
  children.splice(0, children.length, ...linked)
}

/** What has blocks in it, whose HTML is not part of a text. */
const HOLDS_BLOCKS = new Set(["blockquote", "footnoteDefinition", "listItem"])

type Place = ReturnType<typeof placeInHighlight>
const asWritten: Place = ({ offset = 0 }) => offset

type Read = {
  constructs: Construct[]
  /** The place that the nodes of the construct at a place count from. */
  baseAt: (place: number) => number
}

/** The constructs of `text` from `offset` on, those in table cells if asked. */
function readConstructs(
  text: string,
  offset: number,
  inTables: boolean,
  { long, piece }: PieceSizes,
): Read {
  const body = text.slice(offset)
  // The parser does not count a mark at the start.
  if (inTables || body.length < long || body.startsWith("\uFEFF"))
    return {
      constructs: readAll(body, offset, inTables).constructs,
      baseAt: () => offset,
    }
  const { constructs, baseAt } = readInPieces(body, piece, (part) =>
    readAll(part),
  )
  return {
    constructs: constructs.map((construct) => ({
      ...construct,
      from: construct.from + offset,
      to: construct.to + offset,
    })),
    baseAt: (place) => baseAt(place - offset) + offset,
  }
}

/** The constructs of `body`, which is at `offset` in the note. */
function readAll(body: string, offset = 0, inTables = false) {
  const constructs: Construct[] = []
  const walk = (node: Construct["node"], place: Place) => {
    if (node.position) {
      const from = place(node.position.start) + offset
      const to = place(node.position.end) + offset
      constructs.push({ type: node.type, from, to, node })
      if (node.type === "text")
        for (const { index } of body
          .slice(from - offset, to - offset)
          .matchAll(ESCAPE))
          constructs.push({
            type: "escape",
            from: from + index,
            to: from + index + 2,
            node,
          })
    }
    // A table draws its own cells.
    if (!("children" in node) || (node.type === "table" && !inTables)) return
    const inside =
      node.type === "obsidianHighlight" && node.value?.includes("\n")
        ? placeInHighlight(body, node)
        : place
    const children: Construct["node"][] = node.children ?? []
    const formatting = formattingOf(HOLDS_BLOCKS.has(node.type) ? [] : children)
    for (const [index, child] of children.entries()) {
      const last = children[formatting.get(index)?.end ?? -1]
      if (child.position && last?.position)
        constructs.push({
          type: FORMATTING,
          from: inside(child.position.start) + offset,
          to: inside(last.position.end) + offset,
          node: child,
        })
      walk(child, inside)
    }
  }
  const { children } = parse(body)
  for (const node of children) walk(node, asWritten)
  return { constructs, last: children.at(-1) }
}

/**
 * The constructs of `text`, and `text` without its comments of several lines. A
 * `%%…%%` that starts a line can go over blocks of any kind, which the parser
 * would read, so they are blanked out for it. The text after one is a paragraph.
 */
function readBlocks(
  text: string,
  offset: number,
  inTables = false,
  sizes = PIECES,
) {
  const comments: Construct[] = []
  for (let source = text; ; ) {
    const { constructs, baseAt } = readConstructs(
      source,
      offset,
      inTables,
      sizes,
    )
    let end = 0
    let next = ""
    for (const { node, from: start } of constructs) {
      if (node.type !== "paragraph" && node.type !== "heading") continue
      // The definitions right above a heading count as part of it.
      const first = node.children[0]?.position?.start.offset
      const from = first === undefined ? start : first + baseAt(start)
      if (from < end || !source.startsWith("%%", from)) continue
      if (from > 0 && source[from - 1] !== "\n") continue
      const close = source.indexOf("%%", from + 2)
      const lineEnd = source.indexOf("\n", from)
      if (close >= 0 && (lineEnd < 0 || close < lineEnd)) continue
      const to = close < 0 ? source.length : close + 2
      const alone = /^[ \t\r]*(?:\n|$)/.test(source.slice(to))
      next += source.slice(end, from) + (alone ? " " : HIDDEN).repeat(to - from)
      end = to
      const value = source.slice(from, to)
      comments.push({
        type: "obsidianComment",
        from,
        to,
        node: { type: "text", value },
      })
      // What it starts may go on after it, such as a fence left open, and what
      // is after it reads as something else then.
      if (
        constructs.some(
          (one) => one.from < to && one.from >= from && one.to > to,
        )
      )
        break
    }
    if (end === 0)
      return { constructs: [...constructs, ...comments], source, baseAt }
    source = next + source.slice(end)
  }
}

/**
 * Every construct of a note, in the order they start. `codemirror-obsidian-md`
 * 0.3.0 has the same pipeline, but drops tables, code, maths and footnotes.
 */
function parseConstructs(text: string, sizes: PieceSizes): Construct[] {
  let constructs: Construct[]
  try {
    // Frontmatter would read as a rule and a heading.
    const offset = frontmatterLength(text)
    if (text.length >= sizes.long) nextNote()
    const read = readBlocks(text, offset, false, sizes)
    constructs = read.constructs
    const inHtml = htmlReader(read.source, constructs)
    for (const { node, from } of constructs)
      if (node.type === "table")
        linkCells(text, read.baseAt(from), node, inHtml)
    constructs.push(...linksInHtml(constructs, inHtml))
  } catch {
    return []
  }
  const all = resolveReferences(constructs)
  numberFootnotes(text, all)
  return all
}

export type NoteTree = ReturnType<typeof processor.parse>

/**
 * The whole of a note's body as one tree, without its `%%comments%%` of several
 * lines, and with the links in its HTML; and the text its places are in.
 */
export function markdownTree(text: string): { tree: NoteTree; body: string } {
  const offset = frontmatterLength(text)
  const { constructs, source } = readBlocks(text, offset)
  const body = source.slice(offset)
  const tree = parse(body)
  linkCells(source, offset, tree, htmlReader(source, constructs))
  if (source === text) return { tree, body }
  const showText = (node: Construct["node"]) => {
    if (node.type === "text") node.value = node.value.replaceAll(HIDDEN, "")
    if ("children" in node) node.children?.forEach(showText)
  }
  showText(tree)
  return { tree, body }
}

/** Parses a note, a long one in pieces of about the `sizes` given. */
export const previewParser = (sizes: PieceSizes): NoteParser =>
  blockIdParser((text) => parseConstructs(text, sizes))

export const parseMarkdownPreview: NoteParser = previewParser(PIECES)

/** Parses a part of a note, whose text may name the note's definitions. */
export function partParser(definitions: string): NoteParser {
  if (!definitions) return parseMarkdownPreview
  return (text) =>
    parseMarkdownPreview(`${text}\n\n${definitions}`).flatMap((construct) =>
      construct.from < text.length
        ? [{ ...construct, to: Math.min(construct.to, text.length) }]
        : [],
    )
}
