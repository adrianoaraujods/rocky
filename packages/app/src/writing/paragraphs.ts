import type { Change } from "../text-merge.ts"
import { type Edit, moved, type Range, type Reading } from "./marks.ts"
import { isBalanced } from "./typst.ts"

// What the Paragraph items of the writing menu change: what each line of the
// selection starts with.

export type Heading = `heading-${1 | 2 | 3 | 4 | 5 | 6}`
export type Paragraph =
  | "bullet-list"
  | "numbered-list"
  | "task-list"
  | Heading
  | "body"
  | "quote"

type Line = Range & {
  /** What comes before the text of a quote. */
  quote: string
  /** The indentation after that. */
  indent: string
  kind: Paragraph
  /** What makes it that kind, with the spaces after it. */
  marker: Range
  /** The number of a numbered item. */
  number?: number
  /** The line under a heading of the other form, which goes with it. */
  underline?: Range
  /** The call that makes it a quote in a Typst note. */
  call?: { whole: Range; inner: Range }
  blank: boolean
}

export type Language = "markdown" | "typst"

const LISTS = new Set<Paragraph>(["bullet-list", "numbered-list", "task-list"])
const FORM = {
  markdown:
    /^((?:[ \t]{0,3}>[ \t]?)*)([ \t]*)((?:(?:[-*+]|(\d+)[.)])(?:[ \t]+\[[^\]]\])?|#{1,6})(?=[ \t]|$)[ \t]*)?/,
  typst: /^()([ \t]*)((?:-|\+|(\d+)\.|=+)(?=[ \t]|$)[ \t]*)?/,
}

function kindOf(marker: string, language: Language): Paragraph {
  if (/^[#=]/.test(marker))
    return `heading-${Math.min(marker.trim().length, 6)}` as Heading
  if (marker.includes("[")) return "task-list"
  const isBullet = (language === "typst" ? /^-/ : /^[-*+]/).test(marker)
  return isBullet ? "bullet-list" : "numbered-list"
}

export const languageOf = (reading: Reading): Language =>
  reading.quotes ? "typst" : "markdown"

/** The line of the note that `at` is in. */
function lineAt(reading: Reading, at: number): Line {
  const { text } = reading
  const language = languageOf(reading)
  const start = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1
  const end = text.indexOf("\n", at)
  const to = end < 0 ? text.length : end
  const call = reading.quotes
    ?.filter(({ inner }) => inner.from <= to && inner.to >= start)
    .at(-1)
  const from =
    call && call.whole.from >= start ? Math.max(start, call.inner.from) : start
  const source = text.slice(from, to)
  const [all = "", quote = "", indent = "", marker = "", number] =
    FORM[language].exec(source) ?? []
  const markerFrom = from + quote.length + indent.length
  const line: Line = {
    from,
    to,
    quote,
    indent,
    kind: "body",
    marker: { from: markerFrom, to: from + all.length },
    blank: !source.slice(all.length).trim(),
    ...(call ? { call } : {}),
  }
  if (marker) {
    line.kind = kindOf(marker, language)
    if (number) line.number = Number(number)
    return line
  }
  if (call) return { ...line, kind: "quote" }
  const underline = reading.excluded.find((range) => range.from === to)
  const sign = underline && text.slice(underline.from, underline.to).trim()
  if (
    language === "markdown" &&
    underline &&
    /^[\s>]*(=+|-+)$/.test(sign ?? "")
  )
    return {
      ...line,
      kind: sign?.endsWith("=") ? "heading-1" : "heading-2",
      underline,
    }
  if (quote && !isInCallout(text, start))
    return {
      ...line,
      kind: "quote",
      marker: { from: from + quote.lastIndexOf(">"), to: markerFrom },
    }
  return line
}

/** Whether the quoted line that starts at `from` is part of a callout. */
function isInCallout(text: string, from: number): boolean {
  let start = from
  while (start > 0) {
    const before = text.lastIndexOf("\n", start - 2) + 1
    if (start < 2 || !/^[ \t]{0,3}>/.test(text.slice(before, start))) break
    start = before
  }
  return /^[ \t]{0,3}>[ \t]*\[!/.test(text.slice(start))
}

const startsIn = (ranges: readonly Range[], at: number) =>
  ranges.some(({ from, to }) => from <= at && to > at)

/** The lines of the selection that are paragraphs. */
function linesOf(reading: Reading, selection: Range): Line[] {
  const { text } = reading
  const lines: Line[] = []
  let at = Math.max(selection.from, reading.start)
  if (selection.to < at) return []
  for (;;) {
    const line = lineAt(reading, at)
    const content = line.marker.to
    const isCallout = /^\[![^\]]+\]/.test(text.slice(content, line.to))
    if (!startsIn(reading.fixed, content) && !isCallout) lines.push(line)
    at = line.to + 1
    // One that ends at the start of a line has nothing of that line.
    if (at >= selection.to && (at > selection.to || selection.from < at)) break
    if (at > text.length) break
  }
  const written = lines.filter(({ blank, marker }) => {
    return !blank || marker.from < marker.to
  })
  return written.length > 0 || lines.length > 1 ? written : lines
}

/** The kind that every line of the selection has, if they are all of one. */
export function paragraphOf(
  reading: Reading,
  selection: Range,
): Paragraph | undefined {
  const [first, ...rest] = linesOf(reading, selection)
  return rest.every(({ kind }) => kind === first?.kind)
    ? first?.kind
    : undefined
}

function markerFor(kind: Paragraph, language: Language, number: number) {
  if (kind.startsWith("heading-"))
    return `${(language === "typst" ? "=" : "#").repeat(Number(kind.at(-1)))} `
  switch (kind) {
    case "bullet-list":
      return "- "
    case "numbered-list":
      return language === "typst" ? "+ " : `${number}. `
    case "task-list":
      return "- [ ] "
    default:
      return ""
  }
}

/** The lines right around `line`, unless they are the note's first or last. */
const lineBefore = (reading: Reading, line: Line) => {
  const start = reading.text.lastIndexOf("\n", line.from - 1)
  return line.from > reading.start && start > reading.start
    ? lineAt(reading, start)
    : undefined
}
const lineAfter = (reading: Reading, line: Line) =>
  line.to < reading.text.length ? lineAt(reading, line.to + 1) : undefined

/** Makes each line of the selection a paragraph of `kind`. */
export function paragraphEdit(
  reading: Reading,
  selection: Range,
  kind: Paragraph,
): Edit | undefined {
  const lines = linesOf(reading, selection)
  const [first] = lines
  const last = lines.at(-1)
  if (!first || !last) return undefined
  const turned = lines.filter((line) => line.kind !== kind)
  if (turned.length === 0) return { changes: [] }
  if (languageOf(reading) === "typst")
    return typstEdit(reading, selection, kind, lines, turned)

  const changes: Change[] = []
  const numbers = new Map<string, number>()
  const before = lineBefore(reading, first)
  if (before?.kind === "numbered-list")
    numbers.set(before.quote + before.indent, (before.number ?? 0) + 1)
  /** How much further the lines in an item go, by the item's place. */
  const shifts: { over: number; by: number }[] = []
  const least = Math.min(...lines.map(({ indent }) => indent.length))
  for (const line of lines) {
    const { marker, underline, indent, quote } = line
    const place = quote + indent
    for (const other of numbers.keys())
      if (other.length > place.length) numbers.delete(other)
    const number = numbers.get(place) ?? 1
    if (kind === "numbered-list")
      numbers.set(
        place,
        (line.kind === kind ? (line.number ?? number) : number) + 1,
      )
    while ((shifts.at(-1)?.over ?? -1) >= indent.length) shifts.pop()
    const shift = shifts.reduce((sum, { by }) => sum + by, 0)
    if (line.kind === kind) {
      if (shift > 0)
        changes.push({
          from: marker.from,
          to: marker.from,
          insert: " ".repeat(shift),
        })
      continue
    }
    // In a quote, without its other marker it is one already.
    const isQuoted =
      kind === "quote" && line.kind !== "body" && quote.includes(">")
    const sign = isQuoted
      ? ""
      : kind === "quote"
        ? "> "
        : markerFor(kind, "markdown", number)
    if (LISTS.has(kind)) {
      const old = LISTS.has(line.kind) ? marker.to - marker.from : 0
      // The box of a task is part of its text.
      const width = sign.length - (kind === "task-list" ? 4 : 0)
      const was = line.kind === "task-list" ? 2 : old
      if (old > 0 && width > was)
        shifts.push({ over: indent.length, by: width - was })
      changes.push({ ...marker, insert: " ".repeat(shift) + sign })
    } else
      changes.push({
        from: marker.from - (line.kind === "quote" ? 0 : indent.length - least),
        to: marker.to,
        insert: sign,
      })
    if (underline) changes.push({ ...underline, insert: "" })
  }
  if (kind === "quote") changes.push(...quotedGaps(reading, first, last))
  changes.push(...keptApart(reading, kind, first, last))
  // Lines in an item that are not selected stay in it.
  const by = shifts.reduce((sum, shift) => sum + shift.by, 0)
  const over = shifts[0]?.over ?? 0
  if (by > 0)
    for (
      let next = lineAfter(reading, last);
      next && (next.blank || next.indent.length > over);
      next = lineAfter(reading, next)
    )
      if (!next.blank || next.marker.from < next.marker.to)
        changes.push({
          from: next.from + next.quote.length,
          to: next.from + next.quote.length,
          insert: " ".repeat(by),
        })
  return { changes }
}

/** The empty lines between those that become a quote, to have them in it. */
function quotedGaps(reading: Reading, first: Line, last: Line): Change[] {
  const changes: Change[] = []
  for (
    let line = lineAfter(reading, first);
    line && line.from < last.from;
    line = lineAfter(reading, line)
  )
    if (line.blank && !line.quote && line.marker.from === line.marker.to)
      changes.push({ from: line.from, to: line.from, insert: ">" })
  return changes
}

/**
 * Empty lines that keep the lines beside the selection as they were: Markdown
 * takes a plain line right after an item or a quote for more of it.
 */
function keptApart(
  reading: Reading,
  kind: Paragraph,
  first: Line,
  last: Line,
): Change[] {
  const goesOn = (line: Line) => LISTS.has(line.kind) || line.kind === "quote"
  const depth = ({ quote }: Line) => quote.split(">").length
  const changes: Change[] = []
  const before = lineBefore(reading, first)
  if (
    kind === "body" &&
    before &&
    !before.blank &&
    (goesOn(before) || before.indent)
  ) {
    const outer =
      first.kind === "quote" ? first.quote.replace(/>[^>]*$/, "") : first.quote
    changes.push({
      from: first.from,
      to: first.from,
      insert: `${outer.trimEnd()}\n`,
    })
  }
  const after = lineAfter(reading, last)
  if (
    (LISTS.has(kind) || kind === "quote") &&
    !goesOn(last) &&
    !last.underline &&
    after?.kind === "body" &&
    !after.blank &&
    !startsIn(reading.fixed, after.marker.to) &&
    depth(after) === depth(last)
  )
    changes.push({
      from: after.from,
      to: after.from,
      insert: `${after.quote.trimEnd()}\n`,
    })
  return changes
}

const QUOTE = "#quote(block: true)["

function typstEdit(
  reading: Reading,
  selection: Range,
  kind: Paragraph,
  lines: readonly Line[],
  turned: readonly Line[],
): Edit | undefined {
  const { text, excluded } = reading
  const changes: Change[] = []
  const closing: Change[] = []
  const calls = new Set<NonNullable<Line["call"]>>()
  for (const line of turned) {
    if (line.kind === "quote" && line.call) calls.add(line.call)
    changes.push({ ...line.marker, insert: markerFor(kind, "typst", 1) })
  }
  for (const { whole, inner } of calls)
    changes.push(
      { from: whole.from, to: inner.from, insert: "" },
      { from: inner.to, to: whole.to, insert: "" },
    )
  if (kind === "quote") {
    const groups: Line[][] = [[]]
    for (const line of lines)
      if (line.call) groups.push([])
      else groups.at(-1)?.push(line)
    for (const group of groups) {
      const [first] = group
      const last = group.at(-1)
      if (!first || !last) continue
      if (!isBalanced(text.slice(first.marker.to, last.to))) return undefined
      changes.unshift({
        from: first.marker.from,
        to: first.marker.from,
        insert: QUOTE,
      })
      // A comment would go on over the bracket.
      const hasComment = excluded.some(
        ({ from, to }) => to === last.to && text.startsWith("//", from),
      )
      closing.push({
        from: last.to,
        to: last.to,
        insert: hasComment ? "\n]" : "]",
      })
    }
  }
  const [first] = lines
  const before = first && lineBefore(reading, first)
  // Text further in than an item goes on with it.
  if (kind === "body" && first?.indent && before && !before.blank)
    changes.push({ from: first.from, to: first.from, insert: "\n" })
  return {
    changes: [...changes, ...closing],
    ...(selection.from === selection.to
      ? { cursor: moved(selection.from, changes, 1) }
      : {}),
  }
}
