/**
 * The properties in the text of a drawing (ADR-0038). Excalidraw reads and
 * writes its files without them, so what a page saves is given those the file
 * has, as they are written there.
 */

const KEY = "properties"

/** Where an entry of a JSON object is in its text. */
type Entry = { key: string; from: number; value: number; to: number }

const SPACE = /\s*/y
const PLAIN = /[^\s,\]}]+/y
const MARKS = /["{}[\]]/g

function skipSpace(text: string, at: number): number {
  SPACE.lastIndex = at
  SPACE.exec(text)
  return SPACE.lastIndex
}

/** The end of the string that starts at `at`, or -1. */
function stringEnd(text: string, at: number): number {
  for (let end = text.indexOf('"', at + 1); end >= 0; ) {
    let escapes = 0
    while (text[end - 1 - escapes] === "\\") escapes++
    if (escapes % 2 === 0) return end + 1
    end = text.indexOf('"', end + 1)
  }
  return -1
}

/** The end of the value that starts at `at`, or -1. */
function valueEnd(text: string, at: number): number {
  if (text[at] === '"') return stringEnd(text, at)
  if (text[at] !== "{" && text[at] !== "[") {
    PLAIN.lastIndex = at
    return PLAIN.test(text) ? PLAIN.lastIndex : -1
  }
  let depth = 0
  for (let from = at; ; ) {
    MARKS.lastIndex = from
    const mark = MARKS.exec(text)
    if (!mark) return -1
    from = mark.index + 1
    if (mark[0] === '"') {
      from = stringEnd(text, mark.index)
      if (from < 0) return -1
    } else if (mark[0] === "{" || mark[0] === "[") depth++
    else if (--depth === 0) return from
  }
}

/** The entries of the JSON object that `text` is, if it is one. */
function entriesOf(text: string): Entry[] | undefined {
  const entries: Entry[] = []
  let at = skipSpace(text, 0)
  if (text[at] !== "{") return undefined
  at = skipSpace(text, at + 1)
  while (text[at] === '"') {
    const from = at
    const keyEnd = stringEnd(text, from)
    if (keyEnd < 0) return undefined
    at = skipSpace(text, keyEnd)
    if (text[at] !== ":") return undefined
    const value = skipSpace(text, at + 1)
    const to = valueEnd(text, value)
    if (to < 0) return undefined
    let key: string
    try {
      key = JSON.parse(text.slice(from, keyEnd)) as string
    } catch {
      return undefined
    }
    entries.push({ key, from, value, to })
    at = skipSpace(text, to)
    if (text[at] !== ",") break
    at = skipSpace(text, at + 1)
  }
  return text[at] === "}" ? entries : undefined
}

/** `drawn`, what a page saves, with the properties of the drawing `file`. */
export function withPropertiesOf(file: string, drawn: string): string {
  const entry = entriesOf(file)?.findLast(({ key }) => key === KEY)
  const first = entry && entriesOf(drawn)?.[0]
  if (!first) return drawn
  const start = drawn.indexOf("{") + 1
  const written = file.slice(entry.value, entry.to)
  return `${drawn.slice(0, first.from)}"${KEY}": ${written},${drawn.slice(start)}`
}

/** All the entries but the properties, or the text when it has none. */
function withoutProperties(text: string): string {
  return (
    entriesOf(text)
      ?.filter(({ key }) => key !== KEY)
      .map(({ from, to }) => text.slice(from, to))
      .join() ?? text
  )
}

/**
 * A drawing's text with `null` for its properties: the same text for the same
 * drawing. The rest is as it is, damage included.
 */
export function drawnText(text: string): string {
  const entry = entriesOf(text)?.findLast(({ key }) => key === KEY)
  return entry
    ? `${text.slice(0, entry.value)}null${text.slice(entry.to)}`
    : text
}

/** Whether two files are the same drawing, whatever their properties are. */
export function sameDrawing(one: string, other: string): boolean {
  if (one === other) return true
  return withoutProperties(one) === withoutProperties(other)
}
