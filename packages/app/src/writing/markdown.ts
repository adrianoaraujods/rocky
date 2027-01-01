import type { Construct } from "codemirror-obsidian-md/editor"
import { HIGHLIGHT_COLORS } from "remark-obsidian-md/syntax"

import { frontmatterLength } from "../frontmatter.ts"
import { parseMarkdownPreview } from "../markdown-parse.ts"
import { readTable } from "../markdown-table-model.ts"
import {
  type Atom,
  type Color,
  COLORS,
  type Format,
  type Mark,
  type Range,
  type Reading,
  subtract,
  type Syntax,
} from "./marks.ts"

/** The emoji of each colour: the first one Obsidian has for it. */
const EMOJI = Object.fromEntries(
  COLORS.map((color) => [
    color,
    Object.keys(HIGHLIGHT_COLORS).find(
      (emoji) => HIGHLIGHT_COLORS[emoji] === color,
    ) ?? "",
  ]),
) as Record<Color, string>

const isColor = (name: string | undefined): name is Color =>
  COLORS.some((color) => color === name)

const SIGNS = {
  bold: "**",
  italic: "*",
  strikethrough: "~~",
  highlight: "==",
  math: "$",
  comment: "%%",
}

/** Code between more backticks than it has in a row. */
function codeWrap(text: string) {
  const runs = [...text.matchAll(/`+/g)].map(([run]) => run.length)
  let length = 1
  while (runs.includes(length)) length++
  const space = /^`|`$|^ .* $/.test(text) ? " " : ""
  const fence = "`".repeat(length)
  return { open: fence + space, close: space + fence }
}

const syntax: Syntax = {
  wrap(format, text, _around, color) {
    if (format === "code") return codeWrap(text)
    const sign = SIGNS[format]
    return { open: sign + (color ? EMOJI[color] : ""), close: sign }
  },
  emptyAt(text, at, format) {
    const mark = (open: number, close: number, color?: Color): Mark => ({
      format,
      from: at - open,
      to: at + close,
      open,
      close,
      color,
    })
    if (format === "bold" || format === "italic") {
      // `***|***` is both.
      const before = /\**$/.exec(text.slice(Math.max(0, at - 4), at))?.[0]
      const after = /^\**/.exec(text.slice(at, at + 4))?.[0]
      const length = before?.length ?? 0
      if (length !== after?.length || length > 3) return undefined
      if (format === "bold") return length > 1 ? mark(2, 2) : undefined
      return length % 2 === 1 ? mark(1, 1) : undefined
    }
    const sign = format === "code" ? "`" : SIGNS[format]
    if (!text.startsWith(sign, at)) return undefined
    const colors = format === "highlight" ? [undefined, ...COLORS] : [undefined]
    for (const color of colors) {
      const open = sign + (color ? EMOJI[color] : "")
      if (at >= open.length && text.startsWith(open, at - open.length))
        return mark(open.length, sign.length, color)
    }
    return undefined
  },
  reread: readMarkdown,
}

const FORMAT_OF: Record<string, Format> = {
  strong: "bold",
  emphasis: "italic",
  delete: "strikethrough",
  obsidianHighlight: "highlight",
  inlineCode: "code",
  inlineMath: "math",
  obsidianComment: "comment",
}

/** The mark that a construct of this type is, by its source. */
function markOf(text: string, type: string, range: Range): Mark | undefined {
  const { from, to } = range
  const source = text.slice(from, to)
  const format = FORMAT_OF[type]
  if (!format) return undefined
  const mark = (open: number, close = open): Mark | undefined =>
    source.length >= open + close
      ? { format, from, to, open, close }
      : undefined
  switch (format) {
    case "bold":
      return /^(\*\*|__)[^]*\1$/.test(source) ? mark(2) : undefined
    case "italic":
      return /^([*_])[^]*\1$/.test(source) ? mark(1) : undefined
    case "strikethrough":
      return mark(source.startsWith("~~") ? 2 : 1)
    case "highlight": {
      const emoji = String.fromCodePoint(source.codePointAt(2) ?? 0)
      const color = HIGHLIGHT_COLORS[emoji]
      if (!isColor(color)) return mark(2)
      return { format, from, to, open: 2 + emoji.length, close: 2, color }
    }
    case "code": {
      const fence = /^`+/.exec(source)?.[0].length ?? 1
      const inner = source.slice(fence, -fence)
      return mark(fence + (/^ [^]*\S[^]* $/.test(inner) ? 1 : 0))
    }
    case "math":
      return mark(/^\$+/.exec(source)?.[0].length ?? 1)
    case "comment":
      // One left open goes on to the end of its line.
      return source.endsWith("%%") ? mark(2) : undefined
  }
}

/** What goes with a text and is not written in: all but a link's own text. */
function atomOf(text: string, type: string, range: Range): Atom | undefined {
  const { from, to } = range
  const source = text.slice(from, to)
  switch (type) {
    case "link":
    case "linkReference": {
      const end =
        type === "link" ? source.lastIndexOf("](") : source.indexOf("]")
      return source.startsWith("[") && end > 0
        ? { from, to, inner: [{ from: from + 1, to: from + end }] }
        : range
    }
    case "obsidianFootnote":
      return { from, to, inner: [{ from: from + 2, to: to - 1 }] }
    case "wikiLink":
    case "embed":
    case "image":
    case "imageReference":
    case "footnoteReference":
    case "escape":
    case "html":
      return range
    default:
      return undefined
  }
}

/** Blocks, and parts of them, that hold no text to format. */
const NO_TEXT = new Set([
  "code",
  "math",
  "thematicBreak",
  "definition",
  "blockId",
])

const PREFIX =
  /^[\s>]*(?:(?:[-+*]|\d+[.)])(?:[ \t]+|$)(?:\[[^\]]\](?:[ \t]+|$))?)*(?:#{1,6}(?:[ \t]+|$))?(?:\[\^[^\]]+\]:[ \t]*)?/
const CALLOUT = /^[\s>]*>[ \t]*\[![^\]]+\][-+]?[ \t]*/

/** A table's cells, and the constructs in them, which only the table has. */
function readCells(
  text: string,
  table: Construct,
): { cells: Range[]; constructs: (Range & { type: string })[] } {
  const model = readTable(text.slice(table.from, table.to))
  const cells = (model?.rows ?? []).flatMap((row) =>
    row.cells.map(({ start, end }) => ({
      from: table.from + start,
      to: table.from + end,
    })),
  )
  const start = table.node.position?.start.offset ?? 0
  const constructs: (Range & { type: string })[] = []
  const visit = (node: Construct["node"]) => {
    if (node.position)
      constructs.push({
        type: node.type,
        from: table.from + (node.position.start.offset ?? 0) - start,
        to: table.from + (node.position.end.offset ?? 0) - start,
      })
    if ("children" in node) node.children?.forEach(visit)
  }
  if ("children" in table.node) table.node.children?.forEach(visit)
  return { cells, constructs }
}

/** Reads where a Markdown note, or a table's cell, has its formats. */
export function readMarkdown(text: string): Reading {
  const marks: Mark[] = []
  const atoms: Atom[] = []
  const excluded: Range[] = []
  const fixed: Range[] = []
  const add = (type: string, { from, to }: Range) => {
    const mark = markOf(text, type, { from, to })
    const atom = atomOf(text, type, { from, to })
    if (mark) marks.push(mark)
    else if (atom) atoms.push(atom)
  }
  for (const construct of parseMarkdownPreview(text)) {
    const { type, from, to } = construct
    const lineStart = text.lastIndexOf("\n", from - 1) + 1
    if (type === "table") {
      const { cells, constructs } = readCells(text, construct)
      excluded.push(...subtract({ from, to }, cells))
      fixed.push({ from, to })
      for (const one of constructs) add(one.type, one)
    } else if (type === "heading" && !text.startsWith("#", from)) {
      const underline = text.lastIndexOf("\n", to - 1)
      if (underline > from) excluded.push({ from: underline, to })
    } else if (
      NO_TEXT.has(type) ||
      // A comment over several lines, and HTML on lines of its own.
      (type === "obsidianComment" && text.slice(from, to).includes("\n")) ||
      (type === "html" &&
        !text.slice(lineStart, from).trim() &&
        /^[ \t]*(?:\n|$)/.test(text.slice(to)))
    ) {
      excluded.push({ from, to })
      if (type !== "blockId") fixed.push({ from, to })
    } else add(type, { from, to })
  }
  return {
    text,
    marks,
    atoms,
    excluded,
    fixed,
    start: frontmatterLength(text),
    prefix: (line) =>
      (CALLOUT.exec(line) ?? PREFIX.exec(line))?.[0].length ?? 0,
    trimmed: (line) => {
      // The marks that close a heading, and a line break's backslash.
      const end = /^[\s>]*#{1,6}[ \t]/.test(line)
        ? line.replace(/[ \t]+#+[ \t]*$/, "").length
        : line.trimEnd().length
      const slashes = /\\*$/.exec(line.slice(0, end))?.[0].length ?? 0
      return end - (slashes % 2)
    },
    syntax,
  }
}
