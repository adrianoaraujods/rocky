import type { MarkdownLinks } from "@rocky/client"

import { imageMimeType } from "../image-tab.tsx"
import { isDrawingPath, isSpreadsheetPath } from "../paths.ts"
import { fitsWikilink } from "../sheet-embeds.ts"
import {
  type Edit,
  placeFor,
  type Range,
  type Reading,
  type Wrap,
} from "./marks.ts"
import { languageOf } from "./paragraphs.ts"
import { callAround, isBalanced, mathsAround } from "./typst.ts"

// What the menu's items that add something write: links, footnotes and blocks.

export type Block =
  | "table"
  | "callout"
  | "horizontal-line"
  | "code-block"
  | "math-block"

/** Puts `wrap` around the selection, with the cursor at `cursor` of its text. */
function around(
  { from, to }: Range,
  { open, close }: Wrap,
  cursor: number,
): Edit {
  return {
    changes: [
      { from, to: from, insert: open },
      { from: to, to, insert: close },
    ],
    cursor: from + cursor,
  }
}

/** Where inline markup can go: not in code, nor before a list item's text. */
function inlineAt(reading: Reading, { from, to }: Range): Range | undefined {
  const start = placeFor(reading, from)
  const end = placeFor(reading, to)
  return start === undefined || end === undefined || start > end
    ? undefined
    : { from: start, to: end }
}

/** A link whose text is the selection, with the cursor where its target goes. */
export function linkEdit(
  reading: Reading,
  selection: Range,
  form: MarkdownLinks | undefined,
): Edit | undefined {
  const at = inlineAt(reading, selection)
  if (!at) return undefined
  const { text } = reading
  const label = text.slice(at.from, at.to)
  if (/\n\s*\n/.test(label) || !isBalanced(label)) return undefined
  if (languageOf(reading) === "typst") {
    const open = '#link("")'
    const { close } = callAround("link", text[at.to] ?? "")
    if (label) return around(at, { open: `${open}[`, close }, 7)
    return around(at, { open, close: close.slice(1) }, 7)
  }
  if (form === "markdown" || !fitsWikilink(label))
    return around(at, { open: "[", close: "]()" }, label.length + 3)
  const isInTable = reading.fixed.some(
    ({ from, to }) => from <= at.from && to >= at.to,
  )
  const pipe = isInTable ? "\\|" : "|"
  return around(at, { open: label ? `[[${pipe}` : "[[", close: "]]" }, 2)
}

/** A link to the web, whose address the selection can be. */
export function externalLinkEdit(
  reading: Reading,
  selection: Range,
): Edit | undefined {
  const at = inlineAt(reading, selection)
  if (!at || languageOf(reading) === "typst") return undefined
  const label = reading.text.slice(at.from, at.to)
  if (/^https?:\/\/[^\s()<>]+$/.test(label))
    return around(at, { open: "[](", close: ")" }, 1)
  if (/\n\s*\n/.test(label) || !isBalanced(label)) return undefined
  return around(at, { open: "[", close: "]()" }, label ? label.length + 3 : 1)
}

/** A footnote right after the selection, ready to be written. */
export function footnoteEdit(
  reading: Reading,
  { to }: Range,
): Edit | undefined {
  const at = placeFor(reading, to)
  if (at === undefined) return undefined
  const { open, close } =
    languageOf(reading) === "typst"
      ? callAround("footnote", reading.text[at] ?? "")
      : { open: "^[", close: "]" }
  return {
    changes: [{ from: at, to: at, insert: open + close }],
    cursor: at + open.length,
  }
}

/** A fence that nothing in `text` closes. */
function fenceFor(text: string): string {
  const runs = [...text.matchAll(/`{3,}/g)].map(([run]) => run.length)
  return "`".repeat(Math.max(3, ...runs.map((length) => length + 1)))
}

/** What is written before and after the lines a block takes; ¦ is the cursor. */
function blockAround(
  block: Block,
  body: string,
  language: "markdown" | "typst",
): Wrap | undefined {
  switch (block) {
    case "code-block": {
      const fence = fenceFor(body)
      return { open: `${fence}\n`, close: `\n${fence}` }
    }
    case "math-block": {
      if (language === "markdown")
        return body.includes("$$") || /\n\s*\n/.test(body)
          ? undefined
          : { open: "$$\n", close: "\n$$" }
      const { open, close, escapes } = mathsAround(body)
      return {
        open: open.replace("$", "$ "),
        close: close.replace("$", " $"),
        escapes,
      }
    }
    case "callout":
      return language === "markdown"
        ? { open: "> [!note]\n> ", close: "" }
        : undefined
    case "horizontal-line":
      return {
        open: language === "typst" ? "#line(length: 100%)" : "---",
        close: "",
      }
    case "table":
      return language === "typst"
        ? {
            open: "#table(\n  columns: 2,\n  [",
            close: "], [],\n  [], [],\n)",
          }
        : undefined
  }
}

const TAKES_LINES = new Set<Block>(["code-block", "math-block", "callout"])

/** Text in quote marks: what starts each of its lines. */
const quoteOf = (line: string) =>
  /^(?:[ \t]{0,3}>[ \t]?)*/.exec(line)?.[0] ?? ""

/**
 * A block of its own at the selection. One that holds text takes the lines
 * selected; the others go after them. In a table or code it goes below.
 */
export function blockEdit(
  reading: Reading,
  selection: Range,
  block: Block,
): Edit | undefined {
  const { text, fixed, start, quotes } = reading
  const language = languageOf(reading)
  const lineStart = (at: number) =>
    at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1
  const lineEnd = (at: number) => {
    const end = text.indexOf("\n", at)
    return end < 0 ? text.length : end
  }
  const isEmpty = selection.from === selection.to
  let from = lineStart(Math.max(selection.from, start))
  // One that ends at the start of a line has nothing of that line.
  const last =
    !isEmpty && lineStart(selection.to) === selection.to
      ? selection.to - 1
      : selection.to
  let to = lineEnd(Math.max(last, start))
  // Whole blocks, not a part of one.
  for (const range of [...fixed, ...(quotes?.map(({ whole }) => whole) ?? [])])
    if (range.from < to && range.to > from) {
      from = Math.min(from, lineStart(range.from))
      to = Math.max(to, lineEnd(range.to))
    }

  const takesLines = !isEmpty && TAKES_LINES.has(block)
  const quote = language === "markdown" ? quoteOf(text.slice(from, to)) : ""
  const inQuote = (added: string) => added.replaceAll("\n", `\n${quote}`)
  if (takesLines) {
    const body = text.slice(from, to)
    const wrap = blockAround(block, body, language)
    if (!wrap) return undefined
    const next = to < text.length ? text.slice(to + 1, lineEnd(to + 1)) : ""
    const changes = [
      {
        from: from + quote.length,
        to: from + quote.length,
        insert: inQuote(wrap.open),
      },
      ...(wrap.escapes ?? []).map((at) => ({
        from: from + at,
        to: from + at,
        insert: "\\",
      })),
      { from: to, to, insert: inQuote(wrap.close) },
    ]
    if (block === "callout") {
      for (let at = lineEnd(from); at < to; at = lineEnd(at + 1)) {
        const place = at + 1 + quoteOf(text.slice(at + 1, to)).length
        const own = Math.min(place, at + 1 + quote.length)
        changes.push({ from: own, to: own, insert: "> " })
      }
      // A plain line right after it would be more of it.
      if (next.slice(quote.length).trim())
        changes.push({
          from: to + 1,
          to: to + 1,
          insert: `${quote.trimEnd()}\n`,
        })
    }
    return { changes }
  }

  const wrap = blockAround(block, "", language)
  if (!wrap) return undefined
  const isBlank = (line: string) => !line.slice(quoteOf(line).length).trim()
  const own = text.slice(lineStart(to), to)
  const isOnBlank = isEmpty && isBlank(own) && lineStart(to) >= start
  const lineBefore =
    lineStart(to) > start
      ? text.slice(lineStart(lineStart(to) - 1), lineStart(to) - 1)
      : ""
  const apart = isOnBlank ? (isBlank(lineBefore) ? "" : "\n") : "\n\n"
  const nextLine = to < text.length ? text.slice(to + 1, lineEnd(to + 1)) : ""
  const open = inQuote(apart + wrap.open)
  // What is written next to a line that goes on after it is a line of its own.
  const isLast = to === text.length
  const after = isBlank(nextLine) ? "" : `\n${quote.trimEnd()}`
  const needsLine = block === "horizontal-line" && isLast ? "\n" : ""
  const insert = open + inQuote(wrap.close) + (needsLine || after)
  const isHeld = block !== "horizontal-line"
  return {
    changes: [{ from: to, to, insert }],
    cursor: isHeld
      ? to + open.length
      : isEmpty
        ? to + insert.length + (needsLine || after ? 0 : 1)
        : undefined,
  }
}

/** Whether a note of `language` can show the file at `path` in it. */
export function embeds(language: "markdown" | "typst", path: string): boolean {
  if (language === "typst")
    return /\.(?:typ|png|jpe?g|gif|svg|webp)$/i.test(path)
  return (
    imageMimeType(path) !== undefined ||
    isDrawingPath(path) ||
    isSpreadsheetPath(path) ||
    /\.(?:md|txt)$/i.test(path)
  )
}

/** What shows the vault's file at `path` in a Typst note, before `after`. */
export function typstEmbed(path: string, after: string): string {
  const place = JSON.stringify(`/${path}`)
  if (!/\.typ$/i.test(path))
    return `#image(${place})${/^[([.;]/.test(after) ? ";" : ""}`
  // Nothing else can be on its line.
  return `#include ${place}${after && after !== "\n" ? ";" : ""}`
}

/** Puts what `write` gives for the text after it at the selection's end. */
export function embedEdit(
  reading: Reading,
  { to }: Range,
  write: (after: string) => string,
): Edit | undefined {
  const at = placeFor(reading, to)
  if (at === undefined) return undefined
  const insert = write(reading.text[at] ?? "")
  return {
    changes: [{ from: at, to: at, insert }],
    cursor: at + insert.length,
  }
}
