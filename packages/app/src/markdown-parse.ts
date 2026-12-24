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
import { FORMATTING, formattingOf } from "./markdown-html.ts"
import { longHighlights, placeInHighlight } from "./markdown-highlights.ts"
import { obsidianMaths, readingMathsOf } from "./markdown-maths.ts"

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
  .use(useSyntax, obsidianMaths, longHighlights)
  .freeze()

function parse(text: string) {
  readingMathsOf(text)
  return processor.parse(text)
}

/** Everything a backslash takes the meaning from. */
const ESCAPE = /\\[!-/:-@[-`{-~]/g

type Table = Extract<Construct["node"], { type: "table" }>
type TableRow = Table["children"][number]

/** Parses one table's source, for a cell edited since the note's last parse. */
export function parseTableRow(source: string): TableRow | undefined {
  const [table] = parse(source).children
  return table?.type === "table" ? table.children[0] : undefined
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

/**
 * A `%%…%%` that starts a line can span blocks, which the parse leaves as they
 * are: it becomes one comment, without the constructs inside it.
 */
function withBlockComments(text: string, constructs: Construct[]): Construct[] {
  const comments: Construct[] = []
  let end = 0
  for (const { type, from } of constructs) {
    if (type !== "paragraph" || from < end || !text.startsWith("%%", from))
      continue
    if (from > 0 && text[from - 1] !== "\n") continue
    const close = text.indexOf("%%", from + 2)
    end = close < 0 ? text.length : close + 2
    comments.push({
      type: "obsidianComment",
      from,
      to: end,
      node: { type: "text", value: text.slice(from, end) },
    })
  }
  if (comments.length === 0) return constructs
  return [
    ...constructs.filter(
      ({ from }) => !comments.some((c) => from >= c.from && from < c.to),
    ),
    ...comments,
  ]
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
const TAG_START = /(\]\(\s*<)|<(?=[a-z/!?])/gi
/** In place of the `<` of a tag, so that what is in the HTML is parsed. */
const NOT_A_TAG = "\uE000"

function restoreTags(node: Construct["node"]) {
  if ("value" in node && typeof node.value === "string")
    node.value = node.value.replaceAll(NOT_A_TAG, "<")
  if ("alt" in node && node.alt) node.alt = node.alt.replaceAll(NOT_A_TAG, "<")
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
    case "image":
      return {
        type: "link",
        url: node.url,
        children: [{ type: "text", value: node.alt ?? "" }],
      }
    default:
      return null
  }
}

/**
 * The links in a note's HTML, comments too, which the parser takes as it is.
 * The vault core counts them, and a rename rewrites them (ADR-0035).
 */
function linksInHtml(text: string, constructs: Construct[]): Construct[] {
  const inHtml = constructs.filter(
    ({ type, from, to }) =>
      type === "html" && text.slice(from, to).includes("["),
  )
  if (inHtml.length === 0) return []
  const definitions = definitionsOf(text, constructs)
  return inHtml.flatMap(({ from, to }) => {
    const source = text
      .slice(from, to)
      .replace(TAG_START, (all, link?: string) => (link ? all : NOT_A_TAG))
    const parsed = `${source}\n\n${definitions}`
    const inside = withBlockComments(parsed, readConstructs(parsed, 0, true))
    return resolveReferences(inside).flatMap((construct) => {
      const { node } = construct
      // Not an address on its own, as in `href="https://…"`.
      if (
        construct.to > source.length ||
        !/^!?\[/.test(source.slice(construct.from))
      )
        return []
      const link = plainLink(node)
      if (!link) return []
      restoreTags(link)
      return {
        type: link.type,
        from: from + construct.from,
        to: from + construct.to,
        node: link,
      }
    })
  })
}

/** What has blocks in it, whose HTML is not part of a text. */
const HOLDS_BLOCKS = new Set(["blockquote", "footnoteDefinition", "listItem"])

type Place = ReturnType<typeof placeInHighlight>
const asWritten: Place = ({ offset = 0 }) => offset

/** The constructs of `text` from `offset` on, those in table cells if asked. */
function readConstructs(
  text: string,
  offset: number,
  inTables = false,
): Construct[] {
  const body = text.slice(offset)
  const constructs: Construct[] = []
  const walk = (node: Construct["node"], place: Place) => {
    if (node.position) {
      const from = place(node.position.start) + offset
      const to = place(node.position.end) + offset
      constructs.push({ type: node.type, from, to, node })
      if (node.type === "text")
        for (const { index } of text.slice(from, to).matchAll(ESCAPE))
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
  for (const node of parse(body).children) walk(node, asWritten)
  return constructs
}

/**
 * Every construct of a note, in the order they start. `codemirror-obsidian-md`
 * 0.3.0 has the same pipeline, but drops tables, code, maths and footnotes.
 */
function parseConstructs(text: string): Construct[] {
  let constructs: Construct[]
  try {
    // Frontmatter would read as a rule and a heading.
    constructs = readConstructs(text, frontmatterLength(text))
    constructs.push(...linksInHtml(text, constructs))
  } catch {
    return []
  }
  const all = resolveReferences(withBlockComments(text, constructs))
  numberFootnotes(text, all)
  return all
}

export const parseMarkdownPreview: NoteParser = blockIdParser(parseConstructs)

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
