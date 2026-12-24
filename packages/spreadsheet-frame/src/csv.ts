/**
 * Separated values, as spreadsheets write them (RFC 4180): quoted fields hold
 * separators, quotes (doubled) and line breaks. A field is kept as the file
 * has it, quotes and all, so saving can write back what nobody changed. Pure,
 * so the frame's file handling is tested without a browser.
 */

export type LineBreak = "\n" | "\r\n" | "\r"

/** What a file does its own way, and keeps when it is saved. */
export type CsvFormat = {
  separator: "," | ";" | "\t"
  /** The one most rows end in; new rows do too. */
  lineBreak: LineBreak
  /** Whether the last row ends in a line break too. */
  endsInBreak: boolean
  /** Whether every row has the same number of fields. */
  rectangular: boolean
}

export type CsvRow = {
  /** As written in the file. */
  fields: string[]
  /** The line break after the row, if it has one. */
  end?: LineBreak
}

/** The format of a new file. */
export const DEFAULT_CSV_FORMAT: CsvFormat = {
  separator: ",",
  lineBreak: "\n",
  endsInBreak: true,
  rectangular: true,
}

function scan(text: string, separator: string): CsvRow[] {
  const rows: CsvRow[] = []
  let fields: string[] = []
  let start = 0 // of the current field
  let quoted = false
  for (let index = 0; index < text.length; index++) {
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
      fields.push(text.slice(start, index))
      start = index + 1
    } else if (char === "\n" || char === "\r") {
      const end =
        char === "\n" ? "\n" : text.charAt(index + 1) === "\n" ? "\r\n" : "\r"
      fields.push(text.slice(start, index))
      rows.push({ fields, end })
      fields = []
      index += end.length - 1
      start = index + 1
    }
  }
  if (start < text.length || fields.length > 0) {
    // A quote left open is closed, or what is added later would end up in it.
    fields.push(quoted ? `${text.slice(start)}"` : text.slice(start))
    rows.push({ fields })
  }
  return rows
}

/** Rows looked at to tell which separator a file uses. */
const SAMPLE_ROWS = 10

/** What each row that is not blank could be split at, quoted fields aside. */
function sampleRows(text: string) {
  const rows: { "\t": number; ";": number; ",": number; textCommas: number }[] =
    []
  let row = { "\t": 0, ";": 0, ",": 0, textCommas: 0 }
  let quoted = false
  let blank = true
  for (let index = 0; index <= text.length; index++) {
    const char = text.charAt(index)
    if (quoted) {
      if (char === '"') quoted = false
      continue
    }
    if (char === "" || char === "\n" || char === "\r") {
      if (!blank) rows.push(row)
      if (rows.length === SAMPLE_ROWS) break
      row = { "\t": 0, ";": 0, ",": 0, textCommas: 0 }
      blank = true
      continue
    }
    blank = false
    if (char === '"') {
      // At the start of a field, or doubled inside one.
      quoted = index === 0 || /["\t;,\n\r]/.test(text.charAt(index - 1))
    } else if (char === "\t" || char === ";" || char === ",") {
      row[char]++
      // `1,5` and `Doe, Jo`: a comma that is no separator, more often than not.
      if (
        char === "," &&
        /^(\d,\d|.,\s)/.test(text.slice(index - 1, index + 2))
      )
        row.textCommas++
    }
  }
  return rows
}

/**
 * The separator a file uses: the one that splits every row alike. Commas also
 * stand in numbers and text, so beside another separator they need to be more
 * than that. Without one that splits alike, the first row tells.
 */
function separatorOf(text: string): CsvFormat["separator"] {
  const rows = sampleRows(text)
  const [first] = rows
  if (!first) return ","
  const even = (separator: CsvFormat["separator"]) =>
    rows.length > 1 &&
    first[separator] > 0 &&
    rows.every((row) => row[separator] === first[separator])
  if (even(",") && rows.some((row) => row[","] > row.textCommas)) return ","
  for (const separator of ["\t", ";", ","] as const)
    if (even(separator)) return separator
  if (first[","] > 0) return ","
  return first[";"] > 0 ? ";" : first["\t"] > 0 ? "\t" : ","
}

export function parseCsv(input: string): { rows: CsvRow[]; format: CsvFormat } {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input
  const separator = separatorOf(text)
  const rows = scan(text, separator)
  const counts = { "\n": 0, "\r\n": 0, "\r": 0 }
  for (const { end } of rows) if (end) counts[end]++
  const lineBreak = (["\n", "\r\n", "\r"] as const).reduce((best, candidate) =>
    counts[candidate] > counts[best] ? candidate : best,
  )
  const last = rows.at(-1)
  return {
    rows,
    format: {
      separator,
      lineBreak,
      endsInBreak: !last || last.end !== undefined,
      rectangular: rows.every(
        (row) => row.fields.length === rows[0]?.fields.length,
      ),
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
  rows: readonly CsvRow[],
  { separator, lineBreak, endsInBreak }: CsvFormat,
): string {
  return rows
    .map(({ fields, end }, index) => {
      const ends = endsInBreak || index < rows.length - 1
      return fields.join(separator) + (ends ? (end ?? lineBreak) : "")
    })
    .join("")
}
