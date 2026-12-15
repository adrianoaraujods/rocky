/**
 * What the spreadsheet plugin keeps of a workbook: sheets of cells with a
 * value, a formula and a few styles, column widths and merged ranges. The
 * `.xlsx` format holds far more (charts, pivot tables, conditional formats,
 * data validation, macros, theme colours); a workbook saved here loses what
 * is not listed below, and the plugin says so. Pure, so reading and writing
 * files is tested without a browser.
 */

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

/**
 * A workbook of one sheet from CSV rows. A field that is a plain number
 * becomes a number (`007` and `1,5` stay text), so formulas can use it.
 */
export function workbookFromRows(
  rows: readonly (readonly string[])[],
): Workbook {
  const cells: Sheet["cells"] = {}
  rows.forEach((row, rowIndex) => {
    row.forEach((field, column) => {
      if (field === "") return
      const value = NUMBER.test(field) ? Number(field) : field
      ;(cells[rowIndex] ??= {})[column] = { v: value }
    })
  })
  return { sheets: [{ name: "Sheet1", cells, columnWidths: {}, merges: [] }] }
}

function text(value: CellValue | undefined): string {
  if (value === undefined) return ""
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
  return String(value)
}

/** The first sheet as CSV rows: the values, as shown after a formula runs. */
export function rowsFromWorkbook(workbook: Workbook): string[][] {
  const sheet = workbook.sheets[0]
  if (!sheet) return []
  const { rows, columns } = usedSize(sheet)
  const result: string[][] = []
  for (let row = 0; row < rows; row++) {
    const fields: string[] = []
    for (let column = 0; column < columns; column++) {
      fields.push(text(sheet.cells[row]?.[column]?.v))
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
