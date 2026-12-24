/**
 * Reading and writing `.xlsx` (ExcelJS) as a [`Workbook`](./workbook.ts).
 * Only what the workbook model keeps survives a save; everything else in a
 * file (charts, pivot tables, conditional formats, macros, theme colours, …)
 * is dropped, which the plugin tells the user before they save.
 */
import ExcelJS from "exceljs"

import {
  type LoadedWorkbook,
  type SheetLink,
  loadWorkbook,
  workbookBytes,
} from "./exceljs-parts.ts"
import {
  MAX_COLUMNS,
  MAX_ROWS,
  columnLetters,
  columnNumber,
  moveFormula,
} from "./formula.ts"
import {
  type ArrayRange,
  type Cell,
  type CellStyle,
  type CellValue,
  type Link,
  type Merge,
  type Sheet,
  type Workbook,
  emptyWorkbook,
} from "./workbook.ts"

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

/** `B3` or `B3:C4`. */
const RANGE = /^[A-Z]+\d+(:[A-Z]+\d+)?$/

/** `B3` as zero-based row and column. */
function addressOf(address: string): { row: number; column: number } {
  const match = /^([A-Z]+)(\d+)$/.exec(address)
  if (!match) throw new Error(`Not a cell address: ${address}`)
  return {
    row: Number(match[2]) - 1,
    column: columnNumber(match[1] ?? "") - 1,
  }
}

const addressAt = (row: number, column: number) =>
  `${columnLetters(column + 1)}${row + 1}`

function rangeAt(range: Merge): string {
  const from = addressAt(range.startRow, range.startColumn)
  const to = addressAt(range.endRow, range.endColumn)
  return from === to ? from : `${from}:${to}`
}

const sizeOf = (range: Merge) => ({
  rows: range.endRow - range.startRow + 1,
  columns: range.endColumn - range.startColumn + 1,
})

/**
 * The formula of a cell. One filled over a range is kept once, in the cell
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
  if (typeof value !== "object") return value
  if ("richText" in value) {
    return value.richText.map((run) => run.text).join("")
  }
  if ("error" in value) return { error: value.error }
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

/** The range the array formula in a cell fills, or nothing for another formula. */
function arrayOf(cell: ExcelJS.Cell): ArrayRange | undefined {
  // ExcelJS's types leave these two out.
  const { shareType, ref } = cell.model as { shareType?: string; ref?: string }
  if (shareType !== "array") return undefined
  const single = { rows: 1, columns: 1, values: {} }
  // It starts at the formula's cell.
  if (!ref || !RANGE.test(ref)) return single
  return ref.split(":")[0] === cell.address
    ? { ...sizeOf(mergeOf(ref)), values: {} }
    : single
}

/** A link on more cells than this is read for the used part of the sheet only. */
const MAX_LINKED_CELLS = 10_000

/** Gives every cell of a link's range the link, so that each moves with its own. */
function readLinks(
  cells: Sheet["cells"],
  links: readonly SheetLink[],
  used: { rows: number; columns: number },
): void {
  links.forEach(({ ref, to, tip }, index) => {
    const address = ref.replaceAll("$", "").toUpperCase()
    if (!RANGE.test(address)) return
    const at = mergeOf(address)
    const { rows, columns } = sizeOf(at)
    if (rows * columns > MAX_LINKED_CELLS) {
      at.endRow = Math.min(at.endRow, Math.max(at.startRow, used.rows - 1))
      at.endColumn = Math.min(
        at.endColumn,
        Math.max(at.startColumn, used.columns - 1),
      )
    }
    const link: Link = {
      to,
      ...(tip ? { tip } : {}),
      ...(rows > 1 || columns > 1 ? { range: index + 1 } : {}),
    }
    for (let row = at.startRow; row <= at.endRow; row++) {
      const linked = (cells[row] ??= {})
      for (let column = at.startColumn; column <= at.endColumn; column++)
        (linked[column] ??= {}).link = link
    }
  })
}

/** The links of a sheet, those that cells share as few ranges as they make. */
function linksOf({ cells }: Sheet): SheetLink[] {
  const links: SheetLink[] = []
  const done = new Set<string>()
  const isShared = (link: Link, row: number, column: number) => {
    const other = cells[row]?.[column]?.link
    return (
      other !== undefined &&
      link.range !== undefined &&
      other.range === link.range &&
      other.to === link.to &&
      !done.has(addressAt(row, column))
    )
  }
  for (const [rowKey, rowCells] of Object.entries(cells))
    for (const [columnKey, { link }] of Object.entries(rowCells)) {
      const [startRow, startColumn] = [Number(rowKey), Number(columnKey)]
      if (!link || done.has(addressAt(startRow, startColumn))) continue
      let endColumn = startColumn
      while (isShared(link, startRow, endColumn + 1)) endColumn++
      const isWhole = (row: number) => {
        for (let column = startColumn; column <= endColumn; column++)
          if (!isShared(link, row, column)) return false
        return true
      }
      let endRow = startRow
      while (isWhole(endRow + 1)) endRow++
      if (link.range !== undefined)
        for (let row = startRow; row <= endRow; row++)
          for (let column = startColumn; column <= endColumn; column++)
            done.add(addressAt(row, column))
      const ref = rangeAt({ startRow, startColumn, endRow, endColumn })
      links.push({ ref, to: link.to, ...(link.tip ? { tip: link.tip } : {}) })
    }
  return links
}

function readSheet(
  source: ExcelJS.Worksheet,
  { links }: LoadedWorkbook,
): Sheet {
  const cells: Sheet["cells"] = {}
  // The array formulas that fill cells of the row being read.
  let arrays: { row: number; column: number; array: ArrayRange }[] = []
  // ExcelJS's `eachCell` leaves out empty cells that have a format, or makes the
  // ones a file does not have.
  for (let row = 0; row < source.rowCount; row++) {
    const sourceRow = source.findRow(row + 1)
    if (!sourceRow) continue
    arrays = arrays.filter((from) => row < from.row + from.array.rows)
    for (let column = 0; column < sourceRow.cellCount; column++) {
      const cell = sourceRow.findCell(column + 1)
      if (!cell) continue
      const formula = formulaOf(cell)
      const style = styleOf(cell)
      let value = valueOf(plainValueOf(cell))
      const array = formula ? arrayOf(cell) : undefined
      if (array && (array.rows > 1 || array.columns > 1))
        arrays.push({ row, column, array })
      else if (!formula && value !== undefined) {
        const from = arrays.find(
          (each) =>
            column >= each.column && column < each.column + each.array.columns,
        )
        if (from) {
          const values = (from.array.values[row - from.row] ??= {})
          values[column - from.column] = value
          value = undefined
        }
      }
      if (value === undefined && !formula && !style) continue
      const entry: Cell = {
        ...(value === undefined ? {} : { v: value }),
        ...(formula ? { f: `=${formula}` } : {}),
        ...(array ? { array } : {}),
        ...(style ? { s: style } : {}),
      }
      ;(cells[row] ??= {})[column] = entry
    }
  }
  readLinks(cells, links.get(source.id) ?? [], {
    rows: source.rowCount,
    columns: source.columnCount,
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
  let source: LoadedWorkbook
  try {
    source = await loadWorkbook(bytes)
  } catch {
    throw new Error("The file is not an .xlsx workbook.")
  }
  const sheets = source.workbook.worksheets.map((sheet) =>
    readSheet(sheet, source),
  )
  if (sheets.length === 0) return emptyWorkbook()
  return { sheets, ...(source.date1904 ? { date1904: true } : {}) }
}

/**
 * Tells how much of its range an array formula in `sheet` can have. One must
 * not reach into another, a merged range, or a cell with something of its own:
 * then it fills its own cell alone.
 */
function arrayRanges(
  sheet: Sheet,
): (row: number, column: number, array: ArrayRange) => ArrayRange {
  const taken = sheet.merges.map((merge) => ({ ...merge }))
  return (startRow, startColumn, array) => {
    const range = {
      startRow,
      startColumn,
      endRow: Math.min(startRow + array.rows, MAX_ROWS) - 1,
      endColumn: Math.min(startColumn + array.columns, MAX_COLUMNS) - 1,
    }
    const isTaken = taken.some(
      (other) =>
        other.startRow <= range.endRow &&
        other.endRow >= startRow &&
        other.startColumn <= range.endColumn &&
        other.endColumn >= startColumn,
    )
    const isFilled = () => {
      for (let row = startRow; row <= range.endRow; row++) {
        const cells = sheet.cells[row]
        if (!cells) continue
        for (let column = startColumn; column <= range.endColumn; column++) {
          const cell = cells[column]
          if (row === startRow && column === startColumn) continue
          if (cell?.f || cell?.v !== undefined) return true
        }
      }
      return false
    }
    if (isTaken || isFilled()) return { rows: 1, columns: 1, values: {} }
    if (array.rows > 1 || array.columns > 1) taken.push(range)
    return { ...sizeOf(range), values: array.values }
  }
}

function writeSheet(target: ExcelJS.Worksheet, sheet: Sheet): void {
  const arrayRange = arrayRanges(sheet)
  for (const [rowKey, rowCells] of Object.entries(sheet.cells)) {
    for (const [columnKey, cell] of Object.entries(rowCells)) {
      const [row, column] = [Number(rowKey), Number(columnKey)]
      const excelCell = target.getCell(row + 1, column + 1)
      if (cell.f) {
        const array = cell.array && arrayRange(row, column, cell.array)
        excelCell.value = {
          formula: cell.f.replace(/^=/, ""),
          result: cell.v,
          ...(array && {
            shareType: "array",
            ref: rangeAt({
              startRow: row,
              startColumn: column,
              endRow: row + array.rows - 1,
              endColumn: column + array.columns - 1,
            }),
          }),
        } as ExcelJS.CellFormulaValue
        for (const [down, results] of Object.entries(array?.values ?? {}))
          for (const [right, result] of Object.entries(results))
            target.getCell(
              row + Number(down) + 1,
              column + Number(right) + 1,
            ).value = result as ExcelJS.CellValue
      } else if (cell.v !== undefined)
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
  const links = new Map<number, SheetLink[]>()
  if (workbook.date1904) target.properties.date1904 = true
  for (const sheet of workbook.sheets) {
    // Excel's limit on a sheet's name: 31 characters, none of `\ / ? * [ ]`.
    const name = sheet.name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Sheet"
    const targetSheet = target.addWorksheet(name)
    writeSheet(targetSheet, sheet)
    links.set(targetSheet.id, linksOf(sheet))
  }
  // Excel refuses a workbook with no sheet.
  if (target.worksheets.length === 0) target.addWorksheet("Sheet1")
  return workbookBytes(target, links)
}
