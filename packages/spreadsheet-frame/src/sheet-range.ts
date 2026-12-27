/**
 * What a link to a spreadsheet has after `#`: a sheet range, in Excel's
 * notation (`Budget!A1:C3`, `'My sheet'!A1`, `Budget`, `A1:C3`, `B:C`). This is
 * the only place that reads and writes it. Pure, and free of the editor.
 */
import {
  MAX_COLUMNS,
  MAX_ROWS,
  columnLetters,
  columnNumber,
} from "./formula.ts"
import type { Merge } from "./workbook.ts"

/** Cells, zero-based and inclusive; whole columns have all rows, and so on. */
export type Cells = Merge

/** What a sheet range names; the rest is up to whoever follows it. */
export type SheetRange =
  | { sheet?: number; cells?: Cells; missing?: undefined }
  /** The sheet or the cells with this name are not there. */
  | { missing: "sheet" | "range"; name: string }

const ENDS = /^\$?([a-z]{1,3})?\$?([1-9]\d{0,6})?$/i
/** `A1:C3`, `A1`, `B:C` or `2:3`, whether or not a sheet is as large. */
const LIKE_CELLS =
  /^\$?[a-z]{1,3}\$?\d+(:\$?[a-z]{1,3}(\$?\d+)?)?$|^\$?[a-z]{1,3}:\$?[a-z]{1,3}$|^\$?\d+:\$?\d+$/i

function readCells(text: string): Cells | undefined {
  if (!LIKE_CELLS.test(text)) return undefined
  const [from = "", to = from] = text.split(":")
  const [start, end] = [ENDS.exec(from), ENDS.exec(to)]
  if (!start || !end) return undefined
  const span = (at: 1 | 2, max: number): [number, number] | undefined => {
    if (!start[at] && !end[at]) return [0, max - 1]
    if (!start[at] || !end[at]) return undefined
    const lines = [start[at], end[at]].map((line) =>
      at === 1 ? columnNumber(line) : Number(line),
    )
    const [first, last] = [Math.min(...lines), Math.max(...lines)]
    return last <= max ? [first - 1, last - 1] : undefined
  }
  const [columns, rows] = [span(1, MAX_COLUMNS), span(2, MAX_ROWS)]
  return (
    rows &&
    columns && {
      startRow: rows[0],
      endRow: rows[1],
      startColumn: columns[0],
      endColumn: columns[1],
    }
  )
}

/** Excel tells names of sheets apart by neither. */
const sameName = (name: string) => name.normalize("NFC").toLowerCase()

/** Reads what follows `#` in a link to a workbook with these `sheets`. */
export function readSheetRange(
  text: string,
  sheets: readonly string[],
): SheetRange {
  if (text === "") return {}
  const find = (name: string) => {
    const at = sheets.findIndex((sheet) => sameName(sheet) === sameName(name))
    return at < 0 ? undefined : at
  }
  // One written without the quotes it needs is still the sheet's name.
  const whole = find(text)
  if (whole !== undefined) return { sheet: whole }
  const quoted = /^'((?:[^']|'')+)'(?:!(.*))?$/s.exec(text)
  const bang = text.lastIndexOf("!")
  if (!quoted && bang <= 0) {
    if (!LIKE_CELLS.test(text)) return { missing: "sheet", name: text }
    const cells = readCells(text)
    return cells ? { cells } : { missing: "range", name: text }
  }
  const name = quoted?.[1]?.replaceAll("''", "'") ?? text.slice(0, bang)
  const range = quoted ? quoted[2] : text.slice(bang + 1)
  const sheet = find(name)
  if (sheet === undefined) return { missing: "sheet", name }
  if (range === undefined) return { sheet }
  const cells = readCells(range)
  return cells ? { sheet, cells } : { missing: "range", name: range }
}

/**
 * Reads a place in a workbook, which may be a name that stands for the range
 * `named`. A link `inside` the workbook is Excel's, to which a word alone is a
 * cell or such a name before it is a sheet.
 */
export function readPlace(
  place: string,
  sheets: readonly string[],
  named: string | undefined,
  inside = false,
): SheetRange {
  const byName = named && readSheetRange(named.replace(/^=/, ""), sheets)
  const isNamed = byName && !byName.missing
  if (inside) {
    const cells = readSheetRange(place, [])
    if (!cells.missing) return cells
    if (isNamed) return byName
  }
  const range = readSheetRange(place, sheets)
  return range.missing && isNamed ? byName : range
}

/** Cells as Excel writes them: `A1:C3`, `A1`, `B:C`. */
export function writeCells(cells: Cells): string {
  const { startRow, endRow, startColumn, endColumn } = cells
  const allRows = startRow === 0 && endRow === MAX_ROWS - 1
  const allColumns = startColumn === 0 && endColumn === MAX_COLUMNS - 1
  const at = (row: number, column: number) =>
    (allColumns && !allRows ? "" : columnLetters(column + 1)) +
    (allRows ? "" : row + 1)
  const [from, to] = [at(startRow, startColumn), at(endRow, endColumn)]
  return from === to && !allRows && !allColumns ? from : `${from}:${to}`
}

/**
 * The sheet range of the cells written `cells` (`B4`), as the index of the vault
 * names them. In quotes, no name is taken for one of another sheet.
 */
export function writeCellPlace(sheet: string | null, cells: string): string {
  return sheet === null ? cells : `${quoted(sheet)}!${cells}`
}

const quoted = (sheet: string) => `'${sheet.replaceAll("'", "''")}'`

/** The names of sheets that need no quotes, as they are like nothing else. */
const PLAIN = /^[\p{L}_][\p{L}\p{N}_.]*$/u
const LIKE_A_CELL = /^([a-z]{1,3}\d+|r\d*(c\d*)?|c\d*)$/i

/**
 * A sheet range as it goes after the `#` of a link. Of the workbook's `sheets`,
 * one may have a name that reads as this range does without quotes.
 */
export function writeSheetRange(
  { sheet, cells }: { sheet?: string; cells?: Cells },
  sheets: readonly string[] = [],
): string {
  const written = (name: string | undefined) =>
    [name, cells && writeCells(cells)]
      .filter((part) => part !== undefined)
      .join("!")
  if (sheet === undefined) return written(sheet)
  const isPlain =
    PLAIN.test(sheet) &&
    !LIKE_A_CELL.test(sheet) &&
    !(cells && sheets.some((one) => sameName(one) === sameName(written(sheet))))
  return written(isPlain ? sheet : quoted(sheet))
}
