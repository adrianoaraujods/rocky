/**
 * What the spreadsheet plugin keeps of a workbook: what the sheet shows, and
 * the parts of an `.xlsx` that it does not show but writes back (`kept`). The
 * format holds more (charts, pictures, pivot tables, tables); a workbook saved
 * here loses what is not listed below, and the plugin says so. Pure, so
 * reading and writing files is tested without a browser.
 */
import {
  type CsvFormat,
  type CsvRow,
  DEFAULT_CSV_FORMAT,
  readField,
  writeField,
} from "./csv.ts"
import type { ExcelColor, ExcelStyle } from "./excel-style.ts"
import { isWrittenAsShown, readFormatted, writeFormatted } from "./formatted.ts"
import type { Lines } from "./lines.ts"

/** An error a formula gives, or a cell holds (`#N/A`); no text. */
export type CellError = { error: string }

export type CellValue = string | number | boolean | CellError

/** The lines a border can have, by the number Univer has for each. */
export const BORDER_STYLES = [
  "none",
  "thin",
  "hair",
  "dotted",
  "dashed",
  "dashDot",
  "dashDotDot",
  "double",
  "medium",
  "mediumDashed",
  "mediumDashDot",
  "mediumDashDotDot",
  "slantDashDot",
  "thick",
] as const
export type BorderStyle = (typeof BORDER_STYLES)[number]

export type Borders = Partial<
  Record<
    "top" | "right" | "bottom" | "left",
    { style: BorderStyle; color: string }
  >
>

/** The font a workbook's cells have when they do not say. */
export type DefaultFont = { name: string; size: number }

export type CellStyle = {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  /** The font and its size in points, where they are not the workbook's. */
  font?: string
  size?: number
  /** Text colour, `#rrggbb`. */
  color?: string
  /** Background colour, `#rrggbb`. */
  fill?: string
  align?: "left" | "center" | "right"
  /** Where it is not at the bottom. */
  verticalAlign?: "top" | "middle"
  wrap?: boolean
  borders?: Borders
  /** Excel's number format code (`0.00`, `yyyy-mm-dd`, …). */
  numberFormat?: string
}

/** Where a cell leads to. */
export type Link = {
  /** An address (`https:`, `mailto:`, a file), or `#` and a place in the workbook. */
  to: string
  tip?: string
  /** The same number for the cells that share one link of the sheet. */
  range?: number
}

/**
 * The range an array formula (`{=A1:A3*2}`) fills, and its last results in
 * it: by row, then column, both from the formula's cell. Its own is `v`.
 */
export type ArrayRange = {
  rows: number
  columns: number
  values: Record<number, Record<number, CellValue>>
}

export type Cell = {
  /** The value; for a formula, the last result. */
  v?: CellValue
  /** A formula, with its leading `=`. */
  f?: string
  /** Set for an array formula. The other cells it fills have no value of their own. */
  array?: ArrayRange
  s?: CellStyle
  /** The style the file had, by its place in `KeptBook.styles`. */
  base?: number
  link?: Link
  /** The parts of a text in several fonts. Kept while they are the text. */
  runs?: TextRun[]
  /** A comment on the cell. It is not shown. */
  note?: TextRun[]
  /**
   * The field as a `.csv` file has it, where writing the cell would not give the
   * same (`1.50`, `true`, `"Tea"`). It is written back as it is for as long as it
   * still stands for the cell.
   */
  source?: string
}

/** A piece of text in its own font (one of ExcelJS). */
export type TextRun = { text: string; font?: object }

/** A range, zero-based and inclusive. */
export type Merge = {
  startRow: number
  endRow: number
  startColumn: number
  endColumn: number
}

export type Sheet = {
  name: string
  /** Cells by row, then column (both zero-based). */
  cells: Record<number, Record<number, Cell>>
  /** Column widths in pixels, by column, where they are not the default. */
  columnWidths: Record<number, number>
  merges: Merge[]
  /** Why the sheet does not show; `veryHidden` ones only a macro can show. */
  state?: "hidden" | "veryHidden"
  /** Where rows are hidden, or have a height (in pixels) that was set. */
  rows?: Record<number, { height?: number; hidden?: true }>
  /** The heights Excel fitted rows to, to show them so. They are not saved. */
  fittedHeights?: Record<number, number>
  hiddenColumns?: number[]
  /** How many rows and columns at the start stay in view. */
  frozen?: { rows: number; columns: number }
  hidesGridlines?: true
  /** `#rrggbb` */
  tabColor?: string
  kept?: KeptSheet
  /** Where the rows and columns of the file are now, if any are elsewhere. */
  lines?: Lines
  /** The cells of the file that were moved, or that others were moved over. */
  moved?: Merge[]
  /** The sheet of the file this is, by its place there. A copy of one has none. */
  origin?: number
  /** The rows of a `.csv` file as it had them, by where they are now. */
  fileRows?: Record<number, FileRow>
  /** Where the columns of a `.csv` file were in it, by where they are now. */
  fileColumns?: Record<number, number>
}

/** What a `.csv` file has for a row besides the fields' text. */
export type FileRow = Pick<CsvRow, "end"> & {
  /** How many fields the row has; the last ones may be empty. */
  width: number
}

/** A name for a range, a value or a formula. */
export type Name = {
  name: string
  /** What it stands for, without a leading `=`. */
  formula: string
  /** The place of the only sheet it is for. */
  sheet?: number
  hidden?: true
  comment?: string
}

/**
 * What a file has for a sheet that the editor does not show. What refers to
 * cells does so as in the file; `Sheet.lines` and `moved` tell where they are.
 */
export type KeptSheet = {
  /** The name it had. */
  name: string
  /** `<conditionalFormatting>` and `<dataValidation>` elements. */
  conditions?: string[]
  validations?: string[]
  /** What to print, and the rows and columns on every page. */
  printArea?: string
  printTitles?: string
  /** The elements that say how to print. */
  print?: string
  fitToPage?: true
  /** Whether the rows that the file says nothing about are hidden. */
  hidesOtherRows?: true
  tabColor?: ExcelColor
  rightToLeft?: true
  zoom?: number
  /** In characters. */
  defaultColumnWidth?: number
  /** In points. */
  defaultRowHeight?: number
}

/** What a file has for the whole workbook that the editor does not show. */
export type KeptBook = {
  styles: ExcelStyle[]
  /** The `<dxf>` styles of conditional formats, which name them by place. */
  conditionStyles?: string[]
  /** The font of cells without a style. */
  font?: ExcelStyle["font"]
  /** The theme's file: its colours and fonts. */
  theme?: string
  /** Title, author and the like; a date as text. */
  properties?: Record<string, string>
}

export type Workbook = {
  sheets: Sheet[]
  names?: Name[]
  kept?: KeptBook
  /** Dates are numbers of days since 1904-01-01, not 1899-12-30. */
  date1904?: true
}

/** A workbook with one empty sheet: a new, empty file. */
export function emptyWorkbook(): Workbook {
  return {
    sheets: [{ name: "Sheet1", cells: {}, columnWidths: {}, merges: [] }],
  }
}

/** The number of rows and columns that hold something (merges included). */
export function usedSize(sheet: Sheet): { rows: number; columns: number } {
  let rows = 0
  let columns = 0
  for (const [row, cells] of Object.entries(sheet.cells)) {
    for (const column of Object.keys(cells)) {
      rows = Math.max(rows, Number(row) + 1)
      columns = Math.max(columns, Number(column) + 1)
    }
  }
  for (const merge of sheet.merges) {
    rows = Math.max(rows, merge.endRow + 1)
    columns = Math.max(columns, merge.endColumn + 1)
  }
  return { rows, columns }
}

/** The errors an `.xlsx` file can hold; Univer has more of its own. */
const ERRORS = new Set([
  "#NULL!",
  "#DIV/0!",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#NUM!",
  "#N/A",
  "#GETTING_DATA",
])

export function isErrorCode(text: string): boolean {
  return ERRORS.has(text)
}

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/

/** Digits a number surely keeps; a longer one (an ID) would come back changed. */
const SAFE_DIGITS = 15

/**
 * What a CSV field puts in a cell. A plain number becomes one, so formulas can
 * use it, and so does a date, a boolean or an error; `007`, `1,5`, `1e5` and
 * numbers too long to be exact stay text.
 */
function cellOfField(field: string): Pick<Cell, "v" | "s"> {
  const formatted = readFormatted(field)
  if (formatted) {
    const { v, numberFormat } = formatted
    return { v, s: { numberFormat } }
  }
  const v = valueOfField(field)
  return v === undefined ? {} : { v }
}

function valueOfField(field: string): CellValue | undefined {
  if (field === "") return undefined
  if (/^(true|false)$/i.test(field)) return field.toLowerCase() === "true"
  if (isErrorCode(field)) return { error: field }
  if (!NUMBER.test(field)) return field
  const digits = field.replace(/^-?[0.]*|\./g, "").length
  const number = Number(field)
  const exact = digits <= SAFE_DIGITS || String(number) === field
  return exact && !Object.is(number, -0) ? number : field
}

/** Whether the CSV field `source` still stands for `cell`. */
export function isSourceOf(source: string, { v, s }: Cell): boolean {
  const written = cellOfField(readField(source))
  if (typeof written.v !== typeof v || plainText(written.v) !== plainText(v))
    return false
  if (typeof v !== "number") return true
  const [before, now] = [written.s?.numberFormat, s?.numberFormat]
  return before === now || (!isWrittenAsShown(before) && !isWrittenAsShown(now))
}

/** A workbook of one sheet from CSV rows. */
export function workbookFromRows(
  rows: readonly CsvRow[],
  format: Pick<CsvFormat, "separator"> = DEFAULT_CSV_FORMAT,
): Workbook {
  const cells: Sheet["cells"] = {}
  const fileRows: Record<number, FileRow> = {}
  const fileColumns: Record<number, number> = {}
  rows.forEach(({ fields, end }, row) => {
    fileRows[row] = { width: fields.length, ...(end ? { end } : {}) }
    fields.forEach((source, column) => {
      fileColumns[column] = column
      const cell = cellOfField(readField(source))
      const keep = writeField(textOf(cell), format) !== source
      if (cell.v === undefined && !keep) return
      ;(cells[row] ??= {})[column] = {
        ...cell,
        ...(keep ? { source } : {}),
      }
    })
  })
  const sheet: Sheet = {
    name: "Sheet1",
    cells,
    columnWidths: {},
    merges: [],
    fileRows,
    fileColumns,
  }
  return { sheets: [sheet] }
}

function plainText(value: CellValue | undefined): string {
  if (value === undefined) return ""
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
  if (typeof value === "object") return value.error
  return String(value)
}

/** The text a `.csv` file has for a cell. */
function textOf({ v, s }: Cell): string {
  const shown =
    typeof v === "number" && s?.numberFormat
      ? writeFormatted({ v, numberFormat: s.numberFormat })
      : undefined
  return shown ?? plainText(v)
}

/**
 * The first sheet as CSV rows: the values, as shown after a formula runs. A
 * row keeps the fields it had in the file even when they are cleared, less
 * those of removed columns. The rows of a file whose rows differ in length are
 * only as long as they need to be; otherwise all are as long as the longest.
 */
export function rowsFromWorkbook(
  workbook: Workbook,
  format: Pick<CsvFormat, "separator" | "rectangular"> = DEFAULT_CSV_FORMAT,
): CsvRow[] {
  const sheet = workbook.sheets[0]
  if (!sheet) return []
  const { cells, fileRows = {}, fileColumns = {} } = sheet
  const used = usedSize(sheet)
  const rowCount = Object.keys(fileRows).reduce(
    (count, row) => Math.max(count, Number(row) + 1),
    used.rows,
  )
  // The columns a row of each width still has, at most.
  const widths = new Map<number, number>()
  const keptWidth = (width: number) => {
    let kept = widths.get(width)
    if (kept === undefined) {
      kept = 0
      for (const [column, origin] of Object.entries(fileColumns))
        if (origin < width) kept = Math.max(kept, Number(column) + 1)
      widths.set(width, kept)
    }
    return kept
  }
  const widthOf = (row: number) =>
    Object.keys(cells[row] ?? {}).reduce(
      (width, column) => Math.max(width, Number(column) + 1),
      keptWidth(fileRows[row]?.width ?? 0),
    )
  let longest = used.columns
  if (format.rectangular)
    for (let row = 0; row < rowCount; row++)
      longest = Math.max(longest, widthOf(row))
  const result: CsvRow[] = []
  for (let row = 0; row < rowCount; row++) {
    const width = format.rectangular ? longest : widthOf(row)
    const end = fileRows[row]?.end
    const fields: string[] = []
    for (let column = 0; column < width; column++) {
      const cell = cells[row]?.[column]
      fields.push(cell?.source ?? writeField(textOf(cell ?? {}), format))
    }
    result.push({ fields, ...(end ? { end } : {}) })
  }
  return result
}

/**
 * What makes two workbooks the same file: a formula's last result is left
 * out, so a recalculation alone is no edit and never rewrites a file.
 */
export function workbookKey(workbook: Workbook): string {
  return JSON.stringify(workbook, (key, value: unknown) => {
    if (
      key === "v" ||
      typeof value !== "object" ||
      value === null ||
      !("f" in value)
    ) {
      return value
    }
    const { v: _result, array, ...rest } = value as Cell
    if (!array) return rest
    return { ...rest, array: { rows: array.rows, columns: array.columns } }
  })
}
