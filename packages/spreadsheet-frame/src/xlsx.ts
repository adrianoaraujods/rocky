/**
 * Reading and writing `.xlsx` (ExcelJS) as a [`Workbook`](./workbook.ts).
 * Only what the workbook model keeps survives a save; everything else in a
 * file (charts, pivot tables, conditional formats, macros, theme colours, …)
 * is dropped, which the plugin tells the user before they save.
 */
import ExcelJS from "exceljs"

import { moveFormula } from "./formula.ts"
import {
  type Cell,
  type CellStyle,
  type CellValue,
  type Merge,
  type Sheet,
  type Workbook,
  emptyWorkbook,
} from "./workbook.ts"

/** Excel's day 0, so day 1 is 1900-01-01 (with its leap-year bug past 1900-03-01). */
const EXCEL_EPOCH = Date.UTC(1899, 11, 30)
const DAY_MS = 86_400_000

const PIXELS_PER_CHARACTER = 7

function fromArgb(value: string | undefined): string | undefined {
  // ExcelJS gives `AARRGGBB`; theme and indexed colours have none.
  return value && /^[0-9a-f]{8}$/i.test(value)
    ? `#${value.slice(2).toLowerCase()}`
    : undefined
}

function toArgb(hex: string): string {
  return `FF${hex.slice(1).toUpperCase()}`
}

/** `B3` as zero-based row and column. */
function addressOf(address: string): { row: number; column: number } {
  const match = /^([A-Z]+)(\d+)$/.exec(address)
  if (!match) throw new Error(`Not a cell address: ${address}`)
  let column = 0
  for (const letter of match[1] ?? "")
    column = column * 26 + letter.charCodeAt(0) - 64
  return { row: Number(match[2]) - 1, column: column - 1 }
}

/**
 * The formula of a cell. ExcelJS has a cell with a formula and a link as the
 * link alone, with the formula left in its model. One filled over a range is kept once, in the cell
 * `sharedFormula` names. Moved here, because ExcelJS's own `cell.formula`
 * also moves what only looks like a cell (a sheet called `Q1 2024`, a text).
 */
function formulaOf(cell: ExcelJS.Cell): string | undefined {
  const { formula, sharedFormula } = cell.model
  if (formula) return formula
  if (!sharedFormula) return undefined
  const first = cell.worksheet.getCell(sharedFormula)
  const filled = first.model.formula
  if (!filled) return undefined
  const from = addressOf(first.address)
  const to = addressOf(cell.address)
  return moveFormula(filled, to.row - from.row, to.column - from.column)
}

/** A cell's value as a plain value, or nothing. */
function valueOf(value: ExcelJS.CellValue): CellValue | undefined {
  if (value === null || value === undefined) return undefined
  if (value instanceof Date) {
    // Text or an error in a cell with a date format is an invalid date here.
    const time = value.getTime()
    return Number.isNaN(time) ? undefined : (time - EXCEL_EPOCH) / DAY_MS
  }
  if (typeof value !== "object") return value
  if ("richText" in value) {
    return value.richText.map((run) => run.text).join("")
  }
  if ("error" in value) return { error: value.error }
  if ("text" in value) {
    const text = value.text
    return typeof text === "string" ? text : valueOf(text)
  }
  return undefined
}

/** What a cell holds, a formula's result in place of the formula. */
function plainValueOf(cell: ExcelJS.Cell): ExcelJS.CellValue {
  // `cell.value` leaves out a result of 0 or FALSE.
  if (cell.type === ExcelJS.ValueType.Formula) return cell.result
  // The rest of a merged range repeats its first cell, and would count again.
  if (cell.type === ExcelJS.ValueType.Merge) return null
  return cell.value
}

function styleOf(cell: ExcelJS.Cell): CellStyle | undefined {
  const style: CellStyle = {}
  if (cell.font?.bold) style.bold = true
  if (cell.font?.italic) style.italic = true
  const text = fromArgb(cell.font?.color?.argb)
  if (text && text !== "#000000") style.color = text
  const fill = cell.fill
  if (fill?.type === "pattern" && fill.pattern === "solid") {
    const background = fromArgb(fill.fgColor?.argb)
    if (background) style.fill = background
  }
  const align = cell.alignment?.horizontal
  if (align === "left" || align === "center" || align === "right") {
    style.align = align
  }
  if (cell.numFmt && cell.numFmt !== "General") {
    style.numberFormat = cell.numFmt
  }
  return Object.keys(style).length > 0 ? style : undefined
}

function mergeOf(range: string): Merge {
  const [from = "", to = from] = range.split(":")
  const start = addressOf(from)
  const end = addressOf(to)
  return {
    startRow: start.row,
    endRow: end.row,
    startColumn: start.column,
    endColumn: end.column,
  }
}

function readSheet(source: ExcelJS.Worksheet): Sheet {
  const cells: Sheet["cells"] = {}
  source.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      const formula = formulaOf(cell)
      const value = valueOf(plainValueOf(cell))
      const link = formula ? undefined : cell.hyperlink
      const style = styleOf(cell)
      if (value === undefined && !formula && !style) return
      const entry: Cell = {
        ...(value === undefined ? {} : { v: value }),
        ...(formula ? { f: `=${formula}` } : {}),
        ...(style ? { s: style } : {}),
        // ExcelJS writes a link only on text, and never on an empty one.
        ...(link && value && typeof value === "string" ? { link } : {}),
      }
      ;(cells[rowNumber - 1] ??= {})[columnNumber - 1] = entry
    })
  })
  const columnWidths: Sheet["columnWidths"] = {}
  // `columns` is null for a sheet that defines none.
  ;(source.columns ?? []).forEach((column, index) => {
    if (column.width) {
      columnWidths[index] = Math.round(column.width * PIXELS_PER_CHARACTER + 5)
    }
  })
  const merges = (
    (source.model as unknown as { merges?: string[] }).merges ?? []
  ).map(mergeOf)
  return { name: source.name, cells, columnWidths, merges }
}

/** The workbook in an `.xlsx` file; an empty file is a new, empty workbook. */
export async function readXlsx(bytes: Uint8Array): Promise<Workbook> {
  if (bytes.length === 0) return emptyWorkbook()
  const source = new ExcelJS.Workbook()
  try {
    await source.xlsx.load(bytes as unknown as ArrayBuffer)
  } catch {
    throw new Error("The file is not an .xlsx workbook.")
  }
  const sheets = source.worksheets.map(readSheet)
  return sheets.length > 0 ? { sheets } : emptyWorkbook()
}

function formulaValue(cell: Cell): ExcelJS.CellValue {
  const formula = (cell.f ?? "").replace(/^=/, "")
  return { formula, result: cell.v } as ExcelJS.CellFormulaValue
}

function writeSheet(target: ExcelJS.Worksheet, sheet: Sheet): void {
  for (const [rowKey, row] of Object.entries(sheet.cells)) {
    for (const [columnKey, cell] of Object.entries(row)) {
      const excelCell = target.getCell(
        Number(rowKey) + 1,
        Number(columnKey) + 1,
      )
      if (cell.f) excelCell.value = formulaValue(cell)
      else if (cell.link && cell.v && typeof cell.v === "string")
        excelCell.value = { text: cell.v, hyperlink: cell.link }
      else if (cell.v !== undefined)
        excelCell.value = cell.v as ExcelJS.CellValue
      const style = cell.s
      if (!style) continue
      if (style.bold || style.italic || style.color) {
        excelCell.font = {
          ...(style.bold ? { bold: true } : {}),
          ...(style.italic ? { italic: true } : {}),
          ...(style.color ? { color: { argb: toArgb(style.color) } } : {}),
        }
      }
      if (style.fill) {
        excelCell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: toArgb(style.fill) },
        }
      }
      if (style.align) excelCell.alignment = { horizontal: style.align }
      if (style.numberFormat) excelCell.numFmt = style.numberFormat
    }
  }
  for (const [column, width] of Object.entries(sheet.columnWidths)) {
    target.getColumn(Number(column) + 1).width =
      (width - 5) / PIXELS_PER_CHARACTER
  }
  for (const merge of sheet.merges) {
    target.mergeCells(
      merge.startRow + 1,
      merge.startColumn + 1,
      merge.endRow + 1,
      merge.endColumn + 1,
    )
  }
}

/** The workbook as an `.xlsx` file. */
export async function writeXlsx(workbook: Workbook): Promise<Uint8Array> {
  const target = new ExcelJS.Workbook()
  for (const sheet of workbook.sheets) {
    // Excel's limit on a sheet's name: 31 characters, none of `\ / ? * [ ]`.
    const name = sheet.name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Sheet"
    writeSheet(target.addWorksheet(name), sheet)
  }
  // Excel refuses a workbook with no sheet.
  if (target.worksheets.length === 0) target.addWorksheet("Sheet1")
  return new Uint8Array(await target.xlsx.writeBuffer())
}
