/**
 * What the spreadsheet plugin keeps of a workbook: sheets of cells with a
 * value, a formula and a few styles, column widths and merged ranges. The
 * `.xlsx` format holds far more (charts, pivot tables, conditional formats,
 * data validation, macros, theme colours); a workbook saved here loses what
 * is not listed below, and the plugin says so. Pure, so reading and writing
 * files is tested without a browser.
 */
import {
  type CsvFormat,
  type CsvRows,
  DEFAULT_CSV_FORMAT,
  readField,
  writeField,
} from "./csv.ts"

export type CellValue = string | number | boolean

export type CellStyle = {
  bold?: boolean
  italic?: boolean
  /** Text colour, `#rrggbb`. */
  color?: string
  /** Background colour, `#rrggbb`. */
  fill?: string
  align?: "left" | "center" | "right"
  /** Excel's number format code (`0.00`, `yyyy-mm-dd`, …). */
  numberFormat?: string
}

export type Cell = {
  /** The value; for a formula, the last result. */
  v?: CellValue
  /** A formula, with its leading `=`. */
  f?: string
  s?: CellStyle
  /**
   * The field as a `.csv` file has it, where writing `v` would not give the
   * same (`1.50`, `"Tea"`, a row's empty last field). It is written back as it
   * is for as long as it still stands for `v`.
   */
  source?: string
}

/** A merged range, zero-based and inclusive. */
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
}

export type Workbook = { sheets: Sheet[] }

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

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?$/

/** Digits a number surely keeps; a longer one (an ID) would come back changed. */
const SAFE_DIGITS = 15

/**
 * The value of a CSV field. A plain number becomes one, so formulas can use
 * it; `007`, `1,5`, `1e5` and numbers too long to be exact stay text.
 */
function valueOfField(field: string): CellValue | undefined {
  if (field === "") return undefined
  if (!NUMBER.test(field)) return field
  const digits = field.replace(/^-?[0.]*|\./g, "").length
  const number = Number(field)
  const exact = digits <= SAFE_DIGITS || String(number) === field
  return exact && !Object.is(number, -0) ? number : field
}

/** Whether the CSV field `source` still stands for the value `v`. */
export function isSourceOf(source: string, v: CellValue | undefined): boolean {
  return (valueOfField(readField(source)) ?? "") === (v ?? "")
}

/** A workbook of one sheet from CSV rows. */
export function workbookFromRows(
  rows: CsvRows,
  format: Pick<CsvFormat, "separator"> = DEFAULT_CSV_FORMAT,
): Workbook {
  const cells: Sheet["cells"] = {}
  rows.forEach((row, rowIndex) => {
    row.forEach((source, column) => {
      const v = valueOfField(readField(source))
      const keep =
        writeField(textOf(v), format) !== source ||
        // An empty field at the end of a row would not be seen to be there.
        (source === "" && column === row.length - 1)
      if (v === undefined && !keep) return
      ;(cells[rowIndex] ??= {})[column] = {
        ...(v === undefined ? {} : { v }),
        ...(keep ? { source } : {}),
      }
    })
  })
  return { sheets: [{ name: "Sheet1", cells, columnWidths: {}, merges: [] }] }
}

function textOf(value: CellValue | undefined): string {
  if (value === undefined) return ""
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
  return String(value)
}

/**
 * The first sheet as CSV rows: the values, as shown after a formula runs. The
 * rows of a file whose rows differ in length are only as long as they need to
 * be; otherwise all are as long as the longest.
 */
export function rowsFromWorkbook(
  workbook: Workbook,
  format: Pick<CsvFormat, "separator" | "rectangular"> = DEFAULT_CSV_FORMAT,
): CsvRows {
  const sheet = workbook.sheets[0]
  if (!sheet) return []
  const { rows, columns } = usedSize(sheet)
  const result: CsvRows = []
  for (let row = 0; row < rows; row++) {
    const cells = sheet.cells[row] ?? {}
    const width = format.rectangular
      ? columns
      : Math.max(0, ...Object.keys(cells).map((column) => Number(column) + 1))
    const fields: string[] = []
    for (let column = 0; column < width; column++) {
      const cell = cells[column]
      fields.push(cell?.source ?? writeField(textOf(cell?.v), format))
    }
    result.push(fields)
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
    const { v: _result, ...rest } = value as Cell
    return rest
  })
}
