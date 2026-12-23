/**
 * Separated values, as spreadsheets write them (RFC 4180): quoted fields hold
 * separators, quotes (doubled) and line breaks. A field is kept as the file
 * has it, quotes and all, so saving can write back what nobody changed. Pure,
 * so the frame's file handling is tested without a browser.
 */

/** What a file does its own way, and keeps when it is saved. */
export type CsvFormat = {
  separator: "," | ";" | "\t"
  lineBreak: "\n" | "\r\n" | "\r"
  /** Whether the last row ends in a line break too. */
  endsInBreak: boolean
  /** Whether every row has the same number of fields. */
  rectangular: boolean
}

/** Rows of fields as written in the file. */
export type CsvRows = string[][]

/** The format of a new file. */
export const DEFAULT_CSV_FORMAT: CsvFormat = {
  separator: ",",
  lineBreak: "\n",
  endsInBreak: true,
  rectangular: true,
}

type Scan = {
  rows: CsvRows
  /** How many rows end in each line break, in the order first seen. */
  breaks: Map<CsvFormat["lineBreak"], number>
  endsInBreak: boolean
}

function scan(text: string, separator: string, maxRows = Infinity): Scan {
  const rows: CsvRows = []
  const breaks: Scan["breaks"] = new Map()
  let row: string[] = []
  let start = 0 // of the current field
  let quoted = false
  let index = 0
  for (; index < text.length && rows.length < maxRows; index++) {
    const char = text.charAt(index)
    // A quote inside a quoted field is doubled, so it closes and opens again.
    if (quoted) {
      if (char === '"') quoted = false
    } else if (char === '"') {
      // Only a field that starts with a quote is quoted (`5" pipe` is not).
      quoted =
        index === start ||
        (text.charAt(start) === '"' && text.charAt(index - 1) === '"')
    } else if (char === separator) {
      row.push(text.slice(start, index))
      start = index + 1
    } else if (char === "\n" || char === "\r") {
      const lineBreak =
        char === "\n" ? "\n" : text.charAt(index + 1) === "\n" ? "\r\n" : "\r"
      breaks.set(lineBreak, (breaks.get(lineBreak) ?? 0) + 1)
      row.push(text.slice(start, index))
      rows.push(row)
      row = []
      index += lineBreak.length - 1
      start = index + 1
    }
  }
  const stopped = index < text.length
  const endsInBreak = start === text.length && row.length === 0
  if (!stopped && !endsInBreak) {
    // A quote left open is closed, or what is added later would end up in it.
    row.push(quoted ? `${text.slice(start)}"` : text.slice(start))
    rows.push(row)
  }
  return { rows, breaks, endsInBreak }
}

/** Rows looked at to tell which separator a file uses. */
const SAMPLE_ROWS = 10

/**
 * The separator a file uses. A tab or semicolon that splits every row alike is
 * it, even beside commas, which are the decimal mark in many locales.
 * Otherwise it is the one that splits the first row the most.
 */
function separatorOf(text: string): CsvFormat["separator"] {
  const candidates = ([",", ";", "\t"] as const).map((separator) => {
    const { rows } = scan(text, separator, SAMPLE_ROWS)
    const widths = rows
      .filter((row) => row.length > 1 || row[0] !== "")
      .map((row) => row.length)
    return {
      separator,
      first: widths[0] ?? 0,
      even:
        widths.length > 1 &&
        widths.every((width) => width > 1 && width === widths[0]),
    }
  })
  const even = candidates.findLast((candidate) => candidate.even)
  const widest = candidates.reduce((best, candidate) =>
    candidate.first > best.first ? candidate : best,
  )
  return (even ?? widest).separator
}

export function parseCsv(input: string): { rows: CsvRows; format: CsvFormat } {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input
  const separator = separatorOf(text)
  const { rows, breaks, endsInBreak } = scan(text, separator)
  let lineBreak = DEFAULT_CSV_FORMAT.lineBreak
  for (const [candidate, count] of breaks) {
    if (count > (breaks.get(lineBreak) ?? 0)) lineBreak = candidate
  }
  return {
    rows,
    format: {
      separator,
      lineBreak,
      endsInBreak,
      rectangular: rows.every((row) => row.length === rows[0]?.length),
    },
  }
}

/** The text a field written as `source` holds. */
export function readField(source: string): string {
  if (!source.startsWith('"')) return source
  // What follows the closing quote belongs to the field, as in Excel.
  const [whole, quoted = ""] = /^"((?:[^"]|"")*)"?/.exec(source) ?? [""]
  return quoted.replaceAll('""', '"') + source.slice(whole.length)
}

/** `text` written as a field, quoted only when it has to be. */
export function writeField(
  text: string,
  { separator }: Pick<CsvFormat, "separator">,
): string {
  return /["\n\r]/.test(text) || text.includes(separator)
    ? `"${text.replaceAll('"', '""')}"`
    : text
}

/** Rows of fields, already written as such, as the text of a file. */
export function serializeCsv(
  rows: readonly (readonly string[])[],
  { separator, lineBreak, endsInBreak }: CsvFormat,
): string {
  const text = rows.map((row) => row.join(separator)).join(lineBreak)
  return rows.length > 0 && endsInBreak ? text + lineBreak : text
}
