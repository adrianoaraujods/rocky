/**
 * Reading and writing `.xlsx` (ExcelJS) as a [`Workbook`](./workbook.ts).
 * Only what the workbook model keeps survives a save; everything else in a
 * file (charts, pictures, pivot tables, tables, …) is dropped, which the
 * plugin tells the user before they save.
 */
import ExcelJS from "exceljs"

import {
  EXCEL_FONT,
  type ExcelStyle,
  argbOf,
  hexOf,
  styleFromExcel,
  styleToExcel,
  themeColors,
  withFont,
} from "./excel-style.ts"
import { escapeText, unescapeText } from "./exceljs-fixes.ts"
import {
  type LoadedWorkbook,
  type SheetAdditions,
  type SheetLink,
  loadWorkbook,
  workbookBytes,
} from "./exceljs-parts.ts"
import {
  MAX_COLUMNS,
  MAX_ROWS,
  columnLetters,
  columnNumber,
  mapReferences,
  moveFormula,
  renameSheets,
} from "./formula.ts"
import { fromFileNames, toFileNames } from "./function-names.ts"
import { movePrinted, placesOf, rulesXml } from "./kept.ts"
import {
  type ArrayRange,
  type Cell,
  type CellStyle,
  type CellValue,
  type DefaultFont,
  type KeptBook,
  type KeptSheet,
  type Link,
  type Merge,
  type Name,
  type Sheet,
  type TextRun,
  type Workbook,
  emptyWorkbook,
} from "./workbook.ts"

const PIXELS_PER_CHARACTER = 7

/** The height of a row with text in Excel's usual font, in pixels. */
const DEFAULT_ROW_HEIGHT = 20

/** Where ExcelJS has a workbook's themes. */
const THEMES = "_themes"

const PIXELS_PER_POINT = 4 / 3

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
  if (cell.type === ExcelJS.ValueType.Formula)
    return typeof cell.result === "string"
      ? unescapeText(cell.result)
      : cell.result
  // The rest of a merged range repeats its first cell, and would count again.
  if (cell.type === ExcelJS.ValueType.Merge) return null
  return cell.value
}

/** The parts of a text in several fonts; nothing when none has one. */
function runsOf(cell: ExcelJS.Cell): TextRun[] | undefined {
  const { value } = cell
  return cell.type === ExcelJS.ValueType.RichText &&
    typeof value === "object" &&
    value &&
    "richText" in value &&
    value.richText.some(({ font }) => font)
    ? value.richText
    : undefined
}

/** The styles of a workbook's cells, each kept once. */
function styleReader(theme: readonly string[], font: DefaultFont) {
  type Shown = { base?: number; s?: CellStyle }
  const styles: ExcelStyle[] = []
  const byObject = new Map<object, Shown>()
  const byText = new Map<string, Shown>()
  const read = (style: ExcelStyle): Shown => {
    let shown = byObject.get(style)
    if (shown) return shown
    const text = JSON.stringify(style)
    shown = byText.get(text)
    if (!shown) {
      const s = styleFromExcel(style, theme, font)
      const hasStyle = Object.keys(style).length > 0
      shown = {
        ...(hasStyle ? { base: styles.push(style) - 1 } : {}),
        ...(s ? { s } : {}),
      }
      byText.set(text, shown)
    }
    byObject.set(style, shown)
    return shown
  }
  return { styles, read }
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

/** What a sheet has that is not in its cells. */
function readRest(
  source: ExcelJS.Worksheet,
  origin: number,
  { parts, names }: LoadedWorkbook,
  theme: readonly string[],
): Partial<Sheet> {
  const {
    setHeights,
    flatRows,
    conditions,
    validations,
    print,
    hidesOtherRows,
  } = parts.get(source.id) ?? {}
  const rows: NonNullable<Sheet["rows"]> = {}
  const fittedHeights: Record<number, number> = {}
  for (let row = 0; row < source.rowCount; row++) {
    const sourceRow = source.findRow(row + 1)
    const height = sourceRow?.height
    const hidden = sourceRow?.hidden || flatRows?.has(row + 1)
    const pixels = height && Math.round(height * PIXELS_PER_POINT)
    const isSet = setHeights?.has(row + 1)
    // Among rows hidden by default, those listed show, and need something to
    // be listed for when they are blank.
    const isOther = hidesOtherRows && !sourceRow
    const isBlank = hidesOtherRows && sourceRow?.cellCount === 0
    if (isOther) rows[row] = { hidden: true }
    else if (hidden || (pixels && isSet) || isBlank)
      rows[row] = {
        ...(pixels && isSet
          ? { height: pixels }
          : isBlank && !hidden
            ? { height: pixels || DEFAULT_ROW_HEIGHT }
            : {}),
        ...(hidden ? { hidden: true } : {}),
      }
    if (pixels && !isSet) fittedHeights[row] = pixels
  }
  const hiddenColumns = (source.columns ?? []).flatMap((column, index) =>
    column.hidden ? [index] : [],
  )
  const view = source.views?.[0]
  const { xSplit = 0, ySplit = 0 } =
    view?.state === "frozen" ? view : { xSplit: 0, ySplit: 0 }
  const { tabColor, defaultColWidth, defaultRowHeight } =
    source.properties as Partial<ExcelJS.WorksheetProperties>
  const shownTab = hexOf(tabColor, theme)
  const printed = (name: string) =>
    names.find((each) => each.name === name && each.sheet === origin)?.formula
  const printArea = printed(PRINT_AREA)
  const printTitles = printed(PRINT_TITLES)
  const kept: KeptSheet = {
    name: source.name,
    ...(conditions ? { conditions } : {}),
    ...(validations ? { validations } : {}),
    ...(printArea ? { printArea } : {}),
    ...(printTitles ? { printTitles } : {}),
    ...(print ? { print } : {}),
    ...(hidesOtherRows ? { hidesOtherRows } : {}),
    ...(source.pageSetup?.fitToPage ? { fitToPage: true } : {}),
    ...(tabColor ? { tabColor } : {}),
    ...(view?.rightToLeft ? { rightToLeft: true } : {}),
    ...(view?.zoomScale && view.zoomScale !== 100
      ? { zoom: view.zoomScale }
      : {}),
    ...(defaultColWidth ? { defaultColumnWidth: defaultColWidth } : {}),
    ...(defaultRowHeight && defaultRowHeight !== 15
      ? { defaultRowHeight }
      : {}),
  }
  return {
    ...(source.state === "hidden" || source.state === "veryHidden"
      ? { state: source.state }
      : {}),
    ...(Object.keys(rows).length > 0 ? { rows } : {}),
    ...(Object.keys(fittedHeights).length > 0 ? { fittedHeights } : {}),
    ...(hiddenColumns.length > 0 ? { hiddenColumns } : {}),
    ...(xSplit > 0 || ySplit > 0
      ? { frozen: { rows: ySplit, columns: xSplit } }
      : {}),
    ...(view?.showGridLines === false ? { hidesGridlines: true } : {}),
    ...(shownTab ? { tabColor: shownTab } : {}),
    kept,
    origin,
  }
}

function readSheet(
  source: ExcelJS.Worksheet,
  origin: number,
  loaded: LoadedWorkbook,
  theme: readonly string[],
  readStyle: ReturnType<typeof styleReader>["read"],
): Sheet {
  const { links, parts } = loaded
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
      const formula = fromFileNames(formulaOf(cell) ?? "")
      const style = readStyle(cell.style)
      const runs = runsOf(cell)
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
      if (value === undefined && !formula && style.base === undefined) continue
      const entry: Cell = {
        ...(value === undefined ? {} : { v: value }),
        ...(formula ? { f: `=${formula}` } : {}),
        ...(array ? { array } : {}),
        ...style,
        ...(runs && value !== undefined ? { runs } : {}),
      }
      ;(cells[row] ??= {})[column] = entry
    }
  }
  readLinks(cells, links.get(source.id) ?? [], {
    rows: source.rowCount,
    columns: source.columnCount,
  })
  for (const { ref, texts } of parts.get(source.id)?.notes ?? []) {
    if (!RANGE.test(ref) || ref.includes(":")) continue
    const { row, column } = addressOf(ref)
    ;((cells[row] ??= {})[column] ??= {}).note = texts
  }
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
  return {
    name: source.name,
    cells,
    columnWidths,
    merges,
    ...readRest(source, origin, loaded, theme),
  }
}

/** The names Excel gives what a sheet prints. */
const PRINT_AREA = "_xlnm.Print_Area"
const PRINT_TITLES = "_xlnm.Print_Titles"
/** Excel's own names; the others are for tables' filters, which are lost. */
const EXCEL_NAME = /^_xlnm\./i

const TEXT_PROPERTIES = [
  "title",
  "subject",
  "creator",
  "keywords",
  "category",
  "description",
  "company",
  "manager",
] as const

function propertiesOf(source: ExcelJS.Workbook): Record<string, string> {
  const properties: Record<string, string> = {}
  for (const name of TEXT_PROPERTIES)
    if (source[name]) properties[name] = String(source[name])
  const { created } = source
  if (created && !Number.isNaN(created.getTime()))
    properties.created = created.toISOString()
  return properties
}

const fontOf = (font: ExcelStyle["font"]): DefaultFont => ({
  name: font?.name ?? EXCEL_FONT.name,
  size: font?.size ?? EXCEL_FONT.size,
})

/** The workbook in an `.xlsx` file; an empty file is a new, empty workbook. */
export async function readXlsx(bytes: Uint8Array): Promise<Workbook> {
  if (bytes.length === 0) return emptyWorkbook()
  let source: LoadedWorkbook
  try {
    source = await loadWorkbook(bytes)
  } catch {
    throw new Error("The file is not an .xlsx workbook.")
  }
  const { font, conditionStyles } = source
  const theme = themeColors(source.theme)
  const { styles, read } = styleReader(theme, fontOf(font))
  const sheets = source.workbook.worksheets.map((sheet, index) =>
    readSheet(sheet, index, source, theme, read),
  )
  if (sheets.length === 0) return emptyWorkbook()
  const names = source.names
    .filter(({ name }) => !EXCEL_NAME.test(name))
    .map((each) => ({ ...each, formula: fromFileNames(each.formula) }))
  const kept: KeptBook = {
    styles,
    ...(conditionStyles.length > 0 ? { conditionStyles } : {}),
    ...(font ? { font } : {}),
    ...(source.theme ? { theme: source.theme } : {}),
    properties: propertiesOf(source.workbook),
  }
  return {
    sheets,
    ...(names.length > 0 ? { names } : {}),
    kept,
    ...(source.date1904 ? { date1904: true } : {}),
  }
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

/** Whether `runs` are the parts of the text `value`. */
function isTextOf(
  runs: readonly TextRun[],
  value: CellValue | undefined,
): boolean {
  return runs.map(({ text }) => text).join("") === value
}

type StyleWriter = (cell: Cell) => ReturnType<typeof styleToExcel> | undefined

function styleWriter(
  styles: readonly ExcelStyle[],
  theme: readonly string[],
  font: DefaultFont,
): StyleWriter {
  // Cells share a style, which ExcelJS writes faster than equal ones.
  const written = new Map<string, ReturnType<typeof styleToExcel>>()
  return ({ s, base }) => {
    if (!s && base === undefined) return undefined
    const key = `${base}${JSON.stringify(s)}`
    let style = written.get(key)
    if (!style) {
      style = styleToExcel(s ?? {}, styles[base ?? -1] ?? {}, theme, font)
      written.set(key, style)
    }
    return style
  }
}

function writeSheet(
  target: ExcelJS.Worksheet,
  sheet: Sheet,
  styleOf: StyleWriter,
): void {
  const arrayRange = arrayRanges(sheet)
  for (const [rowKey, rowCells] of Object.entries(sheet.cells)) {
    for (const [columnKey, cell] of Object.entries(rowCells)) {
      const [row, column] = [Number(rowKey), Number(columnKey)]
      const excelCell = target.getCell(row + 1, column + 1)
      const style = styleOf(cell)
      if (cell.f) {
        const array = cell.array && arrayRange(row, column, cell.array)
        excelCell.value = {
          formula: toFileNames(cell.f.replace(/^=/, "")),
          result: typeof cell.v === "string" ? escapeText(cell.v) : cell.v,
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
      } else if (cell.runs && isTextOf(cell.runs, cell.v))
        excelCell.value = {
          richText: withFont(cell.runs, style?.font),
        } as ExcelJS.CellRichTextValue
      else if (cell.v !== undefined)
        excelCell.value = cell.v as ExcelJS.CellValue
      if (style) excelCell.style = style.style
      if (cell.note) excelCell.note = { texts: cell.note } as ExcelJS.Comment
    }
  }
  // What was hidden to the end is past it once a column comes in before.
  for (const [column, width] of Object.entries(sheet.columnWidths)) {
    if (Number(column) >= MAX_COLUMNS) continue
    target.getColumn(Number(column) + 1).width =
      (width - 5) / PIXELS_PER_CHARACTER
  }
  for (const column of sheet.hiddenColumns ?? [])
    if (column < MAX_COLUMNS) target.getColumn(column + 1).hidden = true
  for (const [row, { height, hidden }] of Object.entries(sheet.rows ?? {})) {
    if (Number(row) >= MAX_ROWS) continue
    const targetRow = target.getRow(Number(row) + 1)
    if (height !== undefined) targetRow.height = height / PIXELS_PER_POINT
    if (hidden) targetRow.hidden = true
    // ExcelJS writes no row that has no cell.
    if (targetRow.cellCount === 0) targetRow.getCell(1)
  }
  // A row that the file does not have would be hidden.
  if (sheet.kept?.hidesOtherRows)
    for (let row = 1; row <= target.rowCount; row++)
      if (target.getRow(row).cellCount === 0) target.getCell(row, 1)
  for (const merge of sheet.merges) {
    // Its cells have borders of their own.
    target.mergeCellsWithoutStyle(
      merge.startRow + 1,
      merge.startColumn + 1,
      merge.endRow + 1,
      merge.endColumn + 1,
    )
  }
}

/** How a sheet looks as a whole, as ExcelJS makes one. */
function optionsOf(
  { kept, frozen, hidesGridlines, tabColor }: Sheet,
  theme: readonly string[],
): Partial<ExcelJS.AddWorksheetOptions> {
  const view = {
    ...(frozen
      ? { state: "frozen", xSplit: frozen.columns, ySplit: frozen.rows }
      : { state: "normal" }),
    ...(hidesGridlines ? { showGridLines: false } : {}),
    ...(kept?.rightToLeft ? { rightToLeft: true } : {}),
    ...(kept?.zoom ? { zoomScale: kept.zoom, zoomScaleNormal: kept.zoom } : {}),
  } as ExcelJS.WorksheetView
  const tab =
    tabColor === hexOf(kept?.tabColor, theme)
      ? kept?.tabColor
      : tabColor && argbOf(tabColor)
  return {
    views: [view],
    properties: {
      ...(tab ? { tabColor: tab } : {}),
      ...(kept?.defaultColumnWidth
        ? { defaultColWidth: kept.defaultColumnWidth }
        : {}),
      ...(kept?.defaultRowHeight
        ? { defaultRowHeight: kept.defaultRowHeight }
        : {}),
    } as ExcelJS.WorksheetProperties,
    ...(kept?.fitToPage ? { pageSetup: { fitToPage: true } } : {}),
  }
}

/** What Excel takes for a name; it finds a file with another damaged. */
const NAME = /^[\p{L}_\\][\p{L}\p{N}_.\\?]{0,254}$/u

/** The names that a file with `sheets` can have. */
function namesFor(sheets: readonly Sheet[], names: readonly Name[]): Name[] {
  const known = new Map(sheets.map(({ name }) => [name.toLowerCase(), name]))
  const used = new Set<string>()
  return names.flatMap((each) => {
    const key = `${each.sheet ?? ""}!${each.name.toLowerCase()}`
    if (used.has(key) || !NAME.test(each.name)) return []
    // One that lost its cells stays, as in Excel: formulas that use it say so.
    const formula = /#REF!/.test(each.formula)
      ? "#REF!"
      : mapReferences(
          each.formula,
          (reference) => reference,
          (name) => known.get(name.toLowerCase()),
        )
    if (formula === undefined) return []
    used.add(key)
    return [{ ...each, formula: toFileNames(formula) }]
  })
}

/** The names of what a sheet of the file prints, for where that is now. */
function printNames(sheets: readonly Sheet[]): Name[] {
  const places = placesOf(sheets)
  return sheets.flatMap((sheet, index) => {
    // A copy of a sheet cannot print a part of the first one.
    if (sheet.origin === undefined) return []
    const { printArea, printTitles } = sheet.kept ?? {}
    return [
      { name: PRINT_AREA, was: printArea },
      { name: PRINT_TITLES, was: printTitles },
    ].flatMap(({ name, was }) => {
      const formula = was && movePrinted(was, sheet, places)
      return formula ? [{ name, formula, sheet: index }] : []
    })
  })
}

/**
 * The sheets and names of a workbook, its sheets called as a file allows: in
 * 31 characters, none of `\ / ? * [ ]`, and no two alike.
 */
function withFileNames(workbook: Workbook): {
  sheets: Sheet[]
  names: readonly Name[]
} {
  const taken = new Set<string>()
  const inFile = new Map<string, string>()
  const sheets = workbook.sheets.map((sheet) => {
    const wanted = sheet.name.replace(/[\\/?*[\]:]/g, " ") || "Sheet"
    let name = wanted.slice(0, 31)
    for (let count = 2; taken.has(name.toLowerCase()); count++) {
      const end = ` (${count})`
      name = wanted.slice(0, 31 - end.length) + end
    }
    taken.add(name.toLowerCase())
    if (name !== sheet.name) inFile.set(sheet.name.toLowerCase(), name)
    return { ...sheet, name }
  })
  const names = workbook.names ?? []
  if (inFile.size === 0) return { sheets, names }
  // As Univer does when a sheet is renamed.
  const renamed = (formula: string) =>
    renameSheets(formula, (name) => inFile.get(name.toLowerCase()) ?? name)
  return {
    sheets: sheets.map((sheet) => ({
      ...sheet,
      cells: mapCells(sheet.cells, ({ f, link, ...cell }) => ({
        ...cell,
        ...(f ? { f: `=${renamed(f.replace(/^=/, ""))}` } : {}),
        ...(link && {
          link: link.to.startsWith("#")
            ? { ...link, to: `#${renamed(link.to.slice(1))}` }
            : link,
        }),
      })),
    })),
    names: names.map((each) => ({ ...each, formula: renamed(each.formula) })),
  }
}

function mapCells(
  cells: Sheet["cells"],
  map: (cell: Cell) => Cell,
): Sheet["cells"] {
  return Object.fromEntries(
    Object.entries(cells).map(([row, ofRow]) => [
      row,
      Object.fromEntries(
        Object.entries(ofRow).map(([column, cell]) => [column, map(cell)]),
      ),
    ]),
  )
}

/** The workbook as an `.xlsx` file. */
export async function writeXlsx(workbook: Workbook): Promise<Uint8Array> {
  const target = new ExcelJS.Workbook()
  const { kept } = workbook
  const links = new Map<number, SheetLink[]>()
  const rules = new Map<number, SheetAdditions>()
  if (workbook.date1904) target.properties.date1904 = true
  const { created, ...properties } = kept?.properties ?? {}
  Object.assign(target, properties)
  if (created) target.created = new Date(created)
  const theme = themeColors(kept?.theme)
  // ExcelJS writes the theme it read, though its types do not say so.
  if (kept?.theme) Object.assign(target, { [THEMES]: { theme1: kept.theme } })
  const styleOf = styleWriter(kept?.styles ?? [], theme, fontOf(kept?.font))
  const { sheets, names } = withFileNames(workbook)
  const places = placesOf(sheets)
  // Excel refuses a workbook that shows no sheet.
  const firstShown = Math.max(
    sheets.findIndex(({ state }) => !state),
    0,
  )
  sheets.forEach((sheet, index) => {
    const targetSheet = target.addWorksheet(sheet.name, optionsOf(sheet, theme))
    if (sheet.state && index !== firstShown) targetSheet.state = sheet.state
    writeSheet(targetSheet, sheet, styleOf)
    links.set(targetSheet.id, linksOf(sheet))
    const { print, hidesOtherRows } = sheet.kept ?? {}
    rules.set(targetSheet.id, {
      rules: rulesXml(sheet, places),
      ...(print ? { print } : {}),
      ...(hidesOtherRows ? { hidesOtherRows } : {}),
    })
  })
  if (target.worksheets.length === 0) target.addWorksheet("Sheet1")
  target.views = [{ activeTab: firstShown }] as ExcelJS.WorkbookView[]
  return workbookBytes(target, {
    links,
    names: [...namesFor(sheets, names), ...printNames(sheets)],
    ...(kept?.font ? { font: kept.font } : {}),
    conditionStyles: kept?.conditionStyles ?? [],
    sheets: rules,
  })
}
