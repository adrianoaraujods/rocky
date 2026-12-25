/**
 * Converts between the plugin's [`Workbook`](./workbook.ts) and Univer's
 * workbook snapshot. Only types come from Univer (its enums are written as
 * the numbers they stand for), so this runs in tests without the editor.
 */
import type {
  DateSystem,
  ICellData,
  IColumnData,
  IRowData,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
  LocaleType,
} from "@univerjs/presets"

import { EXCEL_FONT, isPlainColor } from "./excel-style.ts"
import {
  MAX_COLUMNS,
  MAX_ROWS,
  formulaShape,
  isForEachCell,
  moveFormula,
} from "./formula.ts"
import { type Lines, lineInFile, runsOf, spanInFile } from "./lines.ts"
import {
  type ArrayRange,
  BORDER_STYLES,
  type Borders,
  type Cell,
  type CellError,
  type CellStyle,
  type CellValue,
  type DefaultFont,
  type FileRow,
  type KeptBook,
  type KeptSheet,
  type Link,
  type Merge,
  type Name,
  type Sheet,
  type TextRun,
  type Workbook,
  isErrorCode,
  isSourceOf,
} from "./workbook.ts"

/**
 * `CellValueType`: the kind of a cell's value. An error is a `STRING`, and
 * text that reads like one (`'#N/A`) a `FORCE_STRING`.
 */
const STRING = 1
const NUMBER = 2
const BOOLEAN = 3
const FORCE_STRING = 4
/** `HorizontalAlign`. */
const ALIGN = { left: 1, center: 2, right: 3 } as const
/** `VerticalAlign`; at the bottom is what a cell without one has. */
const VERTICAL_ALIGN = { top: 1, middle: 2 } as const
/** `WrapStrategy.WRAP`. */
const WRAP = 3
const SIDES = { top: "t", right: "r", bottom: "b", left: "l" } as const

/** Where Univer's snapshot has the names, and how it says one is for all sheets. */
const NAMES = "SHEET_DEFINED_NAME_PLUGIN"
const ALL_SHEETS = "AllDefaultWorkbook"

/** A column's width in pixels, from that in characters. */
const pixelsOf = (width: number) => Math.round(width * 7 + 5)

/** Rows and columns a sheet shows beyond its data, so there is room to type. */
const MIN_ROWS = 100
const MIN_COLUMNS = 26
const DEFAULT_COLUMN_WIDTH = 88

/** Excel's format for cells that hold text, whatever it reads like. */
const TEXT_FORMAT = "@"

/** Something Univer keeps by row and column. */
type Matrix<T> = Record<number, Record<number, T | null> | undefined>

/** By workbook, then sheet, the ids they have in the snapshot. */
type BySheet<T> = Record<string, Record<string, Matrix<T> | undefined> | null>

/**
 * What array formulas fill, which Univer keeps outside the snapshot: the
 * ranges, by the formula's cell, and what is in them. These are the
 * parameters of its command `SET_ARRAYS`.
 */
export type UniverArrays = {
  arrayFormulaRange: BySheet<Merge>
  arrayFormulaCellData: BySheet<ICellData>
}

/** The command Univer runs when array formulas have new results. */
export const SET_ARRAYS = "formula.mutation.set-array-formula-data"

/** `DateSystem.Date1904`. */
const DATE_1904 = "date1904" as DateSystem.Date1904

const WORKBOOK_ID = "workbook"
const sheetId = (index: number) => `sheet-${index + 1}`

/** The command Univer runs when cells are moved to others. */
export const MOVE_CELLS = "sheet.mutation.move-range"

/** What of `MOVE_CELLS`'s parameters says which cells. */
type MoveCells = {
  fromRange: Merge
  toRange: Merge
  from: { subUnitId: string }
  to: { subUnitId: string }
}

/**
 * Cells moved to others, by the sheets' ids and as the file has their rows and
 * columns, which Univer moves along with what it keeps of each.
 */
export type CellMove = { from: MovedCells; to: MovedCells }
type MovedCells = { sheet: string; area: Merge | undefined }

/** What Univer keeps of a sheet for this module (its `custom`). */
type SheetCustom = {
  kept?: KeptSheet
  origin?: number
  /**
   * How many rows and columns have the number they had in the file; what is
   * after them is not in the snapshot.
   */
  counted?: { rows: number; columns: number }
}

/** What it keeps of a cell. */
type CellCustom = {
  source?: string
  link?: Link
  linkText?: CellValue
  array?: ArrayRange
  arrayFormula?: string
  arrayResult?: CellValue
  /** A formula as the file had it, where it is no array formula. */
  formula?: string
  error?: string
  base?: number
  runs?: TextRun[]
  note?: TextRun[]
}

function styleToUniver(style: CellStyle): IStyleData {
  return {
    ...(style.bold ? { bl: 1 } : {}),
    ...(style.italic ? { it: 1 } : {}),
    ...(style.underline ? { ul: { s: 1 } } : {}),
    ...(style.strike ? { st: { s: 1 } } : {}),
    ...(style.font ? { ff: style.font } : {}),
    ...(style.size ? { fs: style.size } : {}),
    ...(style.color ? { cl: { rgb: style.color } } : {}),
    ...(style.fill ? { bg: { rgb: style.fill } } : {}),
    ...(style.align ? { ht: ALIGN[style.align] } : {}),
    ...(style.verticalAlign ? { vt: VERTICAL_ALIGN[style.verticalAlign] } : {}),
    ...(style.wrap ? { tb: WRAP } : {}),
    ...(style.borders ? { bd: bordersToUniver(style.borders) } : {}),
    ...(style.numberFormat ? { n: { pattern: style.numberFormat } } : {}),
  } as IStyleData
}

function bordersToUniver(borders: Borders) {
  return Object.fromEntries(
    Object.entries(borders).map(([side, { style, color }]) => [
      SIDES[side as keyof Borders],
      { s: BORDER_STYLES.indexOf(style), cl: { rgb: color } },
    ]),
  )
}

function isText(style: CellStyle | undefined): boolean {
  return style?.numberFormat === TEXT_FORMAT
}

function valueToUniver(value: CellValue): Pick<ICellData, "v" | "t"> {
  if (typeof value === "number") return { v: value, t: NUMBER }
  if (typeof value === "boolean") return { v: value, t: BOOLEAN }
  if (typeof value === "object") return { v: value.error, t: STRING }
  return { v: value, t: isErrorCode(value) ? FORCE_STRING : STRING }
}

function cellToUniver(cell: Cell): ICellData {
  const data: ICellData = cell.v === undefined ? {} : valueToUniver(cell.v)
  if (cell.f) data.f = cell.f
  if (cell.s) data.s = styleToUniver(cell.s)
  const { f: formula, source, link, array, base, runs, note } = cell
  const error =
    !formula && typeof cell.v === "object" ? cell.v.error : undefined
  const custom: CellCustom = {
    ...(source === undefined ? {} : { source }),
    ...(link && { link, linkText: formula ?? cell.v }),
    ...(array && { array, arrayFormula: formula, arrayResult: cell.v }),
    ...(formula && !array ? { formula } : {}),
    ...(error && { error }),
    ...(base === undefined ? {} : { base }),
    ...(runs && { runs }),
    ...(note && { note }),
  }
  // Univer moves this along with the cell when rows are added or sorted.
  if (Object.keys(custom).length > 0) data.custom = custom
  return data
}

function mapValues<T, U>(
  values: Record<number, T> | undefined,
  map: (value: T, index: number) => U,
): Record<number, U> {
  return Object.fromEntries(
    Object.entries(values ?? {}).map(([index, value]) => [
      index,
      map(value, Number(index)),
    ]),
  )
}

const changeLine = <T extends { custom?: unknown }>(
  lines: Record<number, T>,
  line: number,
  data: Partial<T>,
) => {
  lines[line] = { ...lines[line], ...data } as T
}

/** The snapshot Univer opens, for a workbook named `name`. */
export function toUniver(workbook: Workbook, name: string): IWorkbookData {
  const sheets: Record<string, Partial<IWorksheetData>> = {}
  const sheetOrder: string[] = []
  // A rule can be about the cells of another sheet.
  const hasRules = workbook.sheets.some(
    ({ kept }) => kept && isAboutCells(kept),
  )
  workbook.sheets.forEach((sheet, index) => {
    const id = sheetId(index)
    sheetOrder.push(id)
    const cellData: Record<number, Record<number, ICellData>> = {}
    let rows = 0
    let columns = 0
    for (const [row, cells] of Object.entries(sheet.cells)) {
      for (const [column, cell] of Object.entries(cells)) {
        ;(cellData[Number(row)] ??= {})[Number(column)] = cellToUniver(cell)
        rows = Math.max(rows, Number(row) + (cell.array?.rows ?? 1))
        columns = Math.max(columns, Number(column) + (cell.array?.columns ?? 1))
      }
    }
    for (const merge of sheet.merges) {
      rows = Math.max(rows, merge.endRow + 1)
      columns = Math.max(columns, merge.endColumn + 1)
    }
    const rowCount = Math.max(rows + 20, MIN_ROWS)
    const columnCount = Math.max(columns + 5, MIN_COLUMNS)
    const { kept, frozen, tabColor, state } = sheet
    const rowData = mapValues(sheet.fileRows, (row) => ({
      custom: { ...row },
    })) as Record<number, Partial<IRowData>>
    const columnData: Record<number, Partial<IColumnData>> = mapValues(
      sheet.fileColumns,
      (origin) => ({ custom: { origin } }),
    )
    for (const [column, w] of Object.entries(sheet.columnWidths))
      changeLine(columnData, Number(column), { w })
    for (const column of sheet.hiddenColumns ?? [])
      changeLine(columnData, column, { hd: 1 })
    // As fitted (`ah`), until Univer fits them itself.
    for (const [row, ah] of Object.entries(sheet.fittedHeights ?? {}))
      changeLine(rowData, Number(row), { ah, ia: 1 })
    for (const [row, { height, hidden }] of Object.entries(sheet.rows ?? {}))
      changeLine(rowData, Number(row), {
        ...(height === undefined ? {} : { h: height, ia: 0 }),
        ...(hidden ? { hd: 1 } : {}),
      })
    if (hasRules) {
      // Univer moves what is `custom` along with its row or column.
      for (let row = 0; row < rowCount; row++)
        changeLine(rowData, row, {
          custom: {
            ...rowData[row]?.custom,
            line: lineOf(sheet.lines?.rows, row),
          },
        })
      for (let column = 0; column < columnCount; column++)
        changeLine(columnData, column, {
          custom: {
            ...columnData[column]?.custom,
            line: lineOf(sheet.lines?.columns, column),
          },
        })
    }
    const custom: SheetCustom = {
      ...(kept ? { kept } : {}),
      ...(sheet.origin === undefined ? {} : { origin: sheet.origin }),
      ...(hasRules
        ? {
            counted: {
              rows: lineOf(sheet.lines?.rows, rowCount) ?? rowCount,
              columns: lineOf(sheet.lines?.columns, columnCount) ?? columnCount,
            },
          }
        : {}),
    }
    // Without one, Univer gives what is typed a colour of its own.
    const defaultFont = kept && (workbook.kept?.font ?? EXCEL_FONT)
    sheets[id] = {
      id,
      name: sheet.name,
      rowCount,
      columnCount,
      defaultColumnWidth: kept?.defaultColumnWidth
        ? pixelsOf(kept.defaultColumnWidth)
        : DEFAULT_COLUMN_WIDTH,
      cellData,
      columnData,
      rowData,
      mergeData: sheet.merges.map((merge) => ({ ...merge })),
      ...(state ? { hidden: SHEET_STATES[state] } : {}),
      ...(tabColor ? { tabColor } : {}),
      ...(sheet.hidesGridlines ? { showGridlines: 0 } : {}),
      ...(frozen
        ? {
            freeze: {
              startRow: frozen.rows || -1,
              startColumn: frozen.columns || -1,
              ySplit: frozen.rows,
              xSplit: frozen.columns,
            },
          }
        : {}),
      ...(defaultFont
        ? { defaultStyle: { ff: defaultFont.name, fs: defaultFont.size } }
        : {}),
      ...(Object.keys(custom).length > 0 ? { custom } : {}),
    } as Partial<IWorksheetData>
  })
  return {
    id: WORKBOOK_ID,
    name,
    appVersion: "1.6.2",
    locale: "enUS" as LocaleType,
    styles: {},
    sheetOrder,
    sheets,
    ...(workbook.date1904 ? { dateSystem: DATE_1904 } : {}),
    ...(workbook.names
      ? { resources: [{ name: NAMES, data: namesToUniver(workbook.names) }] }
      : {}),
    ...(workbook.kept ? { custom: { kept: workbook.kept } } : {}),
  }
}

/** `SheetTypes.hidden`: Univer shows both alike, but keeps the number. */
const SHEET_STATES = { hidden: 1, veryHidden: 2 } as const

const isAboutCells = (kept: KeptSheet) =>
  (kept.conditions ??
    kept.validations ??
    kept.printArea ??
    kept.printTitles) !== undefined

/** The number in the file of the line that is at `at`. */
const lineOf = (runs: Lines["rows"] | undefined, at: number) =>
  runs ? lineInFile(runs, at) : at

/** A cell or range with its sheet, or several of them. */
const IS_RANGE =
  /^(('([^']|'')+'|[\p{L}\p{N}_.]+)!\$?[A-Z]{0,3}\$?\d*(:\$?[A-Z]{0,3}\$?\d*)?(,|$))+$/iu

type UniverName = {
  id: string
  name: string
  formulaOrRefString: string
  localSheetId?: string
  hidden?: boolean
  comment?: string
}

function namesToUniver(names: readonly Name[]): string {
  const byId = names.map(
    ({ name, formula, sheet, hidden, comment }, index): UniverName => ({
      id: `name-${index + 1}`,
      name,
      formulaOrRefString: IS_RANGE.test(formula) ? formula : `=${formula}`,
      localSheetId: sheet === undefined ? ALL_SHEETS : sheetId(sheet),
      ...(hidden ? { hidden } : {}),
      ...(comment ? { comment } : {}),
    }),
  )
  return JSON.stringify(Object.fromEntries(byId.map((name) => [name.id, name])))
}

function namesFromUniver(data: IWorkbookData): Name[] {
  const text = data.resources?.find(({ name }) => name === NAMES)?.data
  if (!text) return []
  const names = Object.values(JSON.parse(text) as Record<string, UniverName>)
  return names.flatMap(
    ({ name, formulaOrRefString, localSheetId, hidden, comment }) => {
      const isForAll = !localSheetId || localSheetId === ALL_SHEETS
      const sheet = isForAll ? undefined : data.sheetOrder.indexOf(localSheetId)
      // Its sheet was removed.
      if (sheet === -1) return []
      return [
        {
          name,
          formula: formulaOrRefString.replace(/^=/, ""),
          ...(sheet === undefined ? {} : { sheet }),
          ...(hidden ? { hidden: true as const } : {}),
          ...(comment ? { comment } : {}),
        },
      ]
    },
  )
}

/** The last results of the array formulas in `workbook`, for `SET_ARRAYS`. */
export function arraysToUniver(workbook: Workbook): UniverArrays {
  const ranges: Record<string, Matrix<Merge>> = {}
  const data: Record<string, Matrix<ICellData>> = {}
  workbook.sheets.forEach((sheet, index) => {
    const sheetRanges: Matrix<Merge> = {}
    const sheetData: Matrix<ICellData> = {}
    for (const [rowKey, cells] of Object.entries(sheet.cells))
      for (const [columnKey, { v, array }] of Object.entries(cells)) {
        if (!array || (array.rows === 1 && array.columns === 1)) continue
        const [row, column] = [Number(rowKey), Number(columnKey)]
        const range = (sheetRanges[row] ??= {})
        range[column] = {
          startRow: row,
          startColumn: column,
          endRow: row + array.rows - 1,
          endColumn: column + array.columns - 1,
        }
        const put = (down: number, right: number, value: CellValue) =>
          ((sheetData[row + down] ??= {})[column + right] =
            valueToUniver(value))
        if (v !== undefined) put(0, 0, v)
        for (const [down, results] of Object.entries(array.values))
          for (const [right, result] of Object.entries(results))
            put(Number(down), Number(right), result)
      }
    ranges[sheetId(index)] = sheetRanges
    data[sheetId(index)] = sheetData
  })
  return {
    arrayFormulaRange: { [WORKBOOK_ID]: ranges },
    arrayFormulaCellData: { [WORKBOOK_ID]: data },
  }
}

/** A colour as `#rrggbb`, or nothing for one that cannot be written as such. */
function colorOf(rgb: string | null | undefined | void): string | undefined {
  if (!rgb) return undefined
  const text = rgb.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(text)) return text
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text)
  if (short)
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
  const functional = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(text)
  if (functional) {
    return `#${[functional[1], functional[2], functional[3]]
      .map((part) => Math.min(255, Number(part)).toString(16).padStart(2, "0"))
      .join("")}`
  }
  return undefined
}

/** What the styles of a snapshot's cells refer to. */
type Look = { styles: IWorkbookData["styles"]; font: DefaultFont }

function bordersFromUniver(bd: IStyleData["bd"]): Borders | undefined {
  const borders: Borders = {}
  for (const [side, key] of Object.entries(SIDES)) {
    const line = bd?.[key]
    const style = BORDER_STYLES[line?.s ?? 0]
    if (style && style !== "none")
      borders[side as keyof Borders] = {
        style,
        color: colorOf(line?.cl?.rgb) ?? "#000000",
      }
  }
  return Object.keys(borders).length > 0 ? borders : undefined
}

function styleFromUniver(
  style: IStyleData | string | null | undefined | void,
  { styles, font }: Look,
): CellStyle | undefined {
  const data = typeof style === "string" ? styles[style] : style
  if (!data) return undefined
  const result: CellStyle = {}
  if (data.bl === 1) result.bold = true
  if (data.it === 1) result.italic = true
  if (data.ul?.s === 1) result.underline = true
  if (data.st?.s === 1) result.strike = true
  const color = colorOf(data.cl?.rgb)
  if (color && !isPlainColor(color)) result.color = color
  if (data.ff && data.ff !== font.name) result.font = data.ff
  if (data.fs && data.fs !== font.size) result.size = data.fs
  const fill = colorOf(data.bg?.rgb)
  if (fill && fill !== "#ffffff") result.fill = fill
  if (data.ht === ALIGN.left) result.align = "left"
  else if (data.ht === ALIGN.center) result.align = "center"
  else if (data.ht === ALIGN.right) result.align = "right"
  if (data.vt === VERTICAL_ALIGN.top) result.verticalAlign = "top"
  else if (data.vt === VERTICAL_ALIGN.middle) result.verticalAlign = "middle"
  if (data.tb === WRAP) result.wrap = true
  const borders = bordersFromUniver(data.bd)
  if (borders) result.borders = borders
  const pattern = data.n?.pattern
  if (pattern && pattern !== "General") result.numberFormat = pattern
  return Object.keys(result).length > 0 ? result : undefined
}

/** The text of a rich-text cell, which Univer keeps as a document. */
function richText(cell: ICellData): string | undefined {
  const stream = cell.p?.body?.dataStream
  if (typeof stream !== "string") return undefined
  // Paragraph and section marks (\r, \n) and the end mark (\0) are not text.
  return stream
    .replace(/\r\n?$/, "")
    .replaceAll("\r", "\n")
    .replaceAll("\0", "")
}

/** The value of a cell. An error typed in a cell for text is text there. */
function valueOf(cell: ICellData, isForText = false): CellValue | undefined {
  const value = cell.v
  if (value === null || value === undefined) return richText(cell)
  // Typed or worked out, a boolean is 1 or 0.
  if (cell.t === BOOLEAN)
    return typeof value === "string"
      ? /^(true|1)$/i.test(value)
      : Boolean(value)
  if (cell.t === STRING || cell.t === FORCE_STRING) {
    const text = String(value)
    const isError =
      cell.t === STRING &&
      isErrorCode(text) &&
      (!isForText || cell.custom?.error === text)
    return isError ? { error: text } : text
  }
  if (typeof value === "string" && cell.t === NUMBER && value.trim() !== "") {
    const number = Number(value)
    if (!Number.isNaN(number)) return number
  }
  return value
}

type CellVisit = (row: number, column: number, cell: ICellData) => void

function eachCell(sheet: Partial<IWorksheetData>, visit: CellVisit): void {
  for (const [row, columns] of Object.entries(sheet.cellData ?? {})) {
    for (const [column, cell] of Object.entries(
      (columns ?? {}) as Record<string, ICellData | null>,
    )) {
      if (cell) visit(Number(row), Number(column), cell)
    }
  }
}

/**
 * Finds a cell's formula. One filled over a range (`si`) has its text only in
 * one cell, which Univer hands to another when that cell is edited or
 * cleared; the rest have it as moved from there.
 */
function formulasOf(
  sheet: Partial<IWorksheetData>,
): (row: number, column: number, cell: ICellData) => string | undefined {
  const shared = new Map<
    string,
    { row: number; column: number; formula: string }
  >()
  eachCell(sheet, (row, column, { f, si }) => {
    if (f && si) shared.set(si, { row, column, formula: f })
  })
  return (row, column, { f, si }) => {
    if (f) return f
    const from = si ? shared.get(si) : undefined
    return (
      from && moveFormula(from.formula, row - from.row, column - from.column)
    )
  }
}

/** An address as written for people. */
function bareAddress(address: string): string {
  return address.replace(/^(https?:\/\/|mailto:)/i, "").replace(/\/$/, "")
}

/** Whether `text` is the address `link` itself. */
function isAddress(text: unknown, link: string): boolean {
  return typeof text === "string" && bareAddress(text) === bareAddress(link)
}

/**
 * Where a cell that holds `content`, a value or a formula, links to. Another
 * content keeps the link, but an address typed over the one linked to would
 * still lead to the old one. Clearing a cell takes the link along.
 */
function linkOf(
  { custom }: ICellData,
  content: CellValue | undefined,
): Link | undefined {
  const link = custom?.link as Link | undefined
  const isKept =
    link &&
    (content === custom?.linkText ||
      (content !== undefined && !isAddress(custom?.linkText, link.to)))
  return isKept ? link : undefined
}

/** Where a cell of an `.xlsx` file links to, as it is in the editor. */
export const linkIn = (cell: ICellData): Link | undefined =>
  linkOf(cell, cell.f ?? valueOf(cell))

/** The text of a cell, as a `.csv` file has it. */
export function textOf(cell: ICellData): string {
  if (cell.p) return cell.p.body?.dataStream.replace(/\r\n$/, "") ?? ""
  const value = valueOf(cell)
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE"
  return typeof value === "object" ? String(cell.v ?? "") : String(value ?? "")
}

/** What Univer is to keep of `cell` once it links to `link`, or to nothing. */
export function customWithLink(
  cell: ICellData,
  link: Link | undefined,
): NonNullable<ICellData["custom"]> | null {
  const { link: _link, linkText: _text, ...rest } = cell.custom ?? {}
  const custom = link
    ? { ...rest, link, linkText: cell.f ?? valueOf(cell) }
    : rest
  return Object.keys(custom).length > 0 ? custom : null
}

/** The arrays of one sheet. */
type SheetArrays = {
  ranges: Matrix<Merge> | undefined
  data: Matrix<ICellData> | undefined
}

const NOT_AVAILABLE: CellError = { error: "#N/A" }

/**
 * Univer works out every formula as an array formula, but Excel does so only
 * for those the file says are: one that was typed is, if that makes a
 * difference. One the file had stays what it is there.
 */
function typedArray(
  custom: CellCustom,
  formula: string,
  range: Merge | null | undefined,
): ArrayRange | undefined {
  // As it was, which is quick to tell of the many a file can have.
  if (custom.formula === formula) return undefined
  const isFilled =
    range &&
    (range.endRow > range.startRow || range.endColumn > range.startColumn)
  if (!isFilled && !isForEachCell(formula)) return undefined
  return custom.formula !== undefined &&
    formulaShape(custom.formula) === formulaShape(formula)
    ? undefined
    : { rows: 1, columns: 1, values: {} }
}

/**
 * The range an array formula fills, `result` being that of its own cell. It is
 * as large as in the file, or as Univer filled if that is more; one that the
 * user has written anew is as large as Univer filled.
 */
function arrayOf(
  { custom }: ICellData,
  { row, column }: { row: number; column: number },
  formula: string,
  result: CellValue | undefined,
  { ranges, data }: SheetArrays,
): ArrayRange | undefined {
  const range = ranges?.[row]?.[column]
  const array = (custom?.array ??
    typedArray((custom ?? {}) as CellCustom, formula, range)) as
    | ArrayRange
    | undefined
  if (!array) return undefined
  const isEdited =
    formulaShape(formula) !== formulaShape(String(custom?.arrayFormula))
  // Univer has no range for a single result, nor for a cell just moved.
  if (!range && !isEdited && isSameValue(result, custom?.arrayResult))
    return array
  const filled = {
    rows: range ? range.endRow - row + 1 : 1,
    columns: range ? range.endColumn - column + 1 : 1,
  }
  const rows = isEdited ? filled.rows : Math.max(array.rows, filled.rows)
  const columns = isEdited
    ? filled.columns
    : Math.max(array.columns, filled.columns)
  const values: ArrayRange["values"] = {}
  for (let down = 0; down < rows; down++)
    for (let right = 0; right < columns; right++) {
      if (down === 0 && right === 0) continue
      // As Excel fills a range: one row or column is repeated over all of it,
      // and other results leave the rest without a value.
      const fromRow = filled.rows === 1 ? 0 : down
      const fromColumn = filled.columns === 1 ? 0 : right
      let value: CellValue | undefined
      if (fromRow === 0 && fromColumn === 0) value = result
      else if (fromRow >= filled.rows || fromColumn >= filled.columns)
        value = NOT_AVAILABLE
      else {
        const cell = data?.[row + fromRow]?.[column + fromColumn]
        value = cell ? valueOf(cell) : undefined
      }
      if (value !== undefined) (values[down] ??= {})[right] = value
    }
  return { rows, columns, values }
}

function isSameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function cellFromUniver(
  cell: ICellData,
  formula: string | undefined,
  look: Look,
  arrayWith: (
    formula: string,
    result: CellValue | undefined,
  ) => ArrayRange | undefined,
): Cell | undefined {
  const style = styleFromUniver(cell.s, look)
  const value = valueOf(cell, !formula && isText(style))
  const written: unknown = cell.custom?.source
  const source =
    typeof written === "string" &&
    !formula &&
    isSourceOf(written, {
      ...(value === undefined ? {} : { v: value }),
      ...(style ? { s: style } : {}),
    })
      ? written
      : undefined
  const f = formula?.replace(/^=?/, "=")
  const array = f ? arrayWith(f, value) : undefined
  const link = linkOf(cell, f ?? value)
  const { base, runs, note } = (cell.custom ?? {}) as CellCustom
  if (
    value === undefined &&
    !f &&
    !style &&
    !link &&
    !note &&
    base === undefined &&
    source === undefined
  )
    return undefined
  const isTextOfRuns =
    !f && runs?.map(({ text }) => text).join("") === (value ?? "")
  return {
    ...(value === undefined ? {} : { v: value }),
    ...(f ? { f } : {}),
    ...(array ? { array } : {}),
    ...(style ? { s: style } : {}),
    ...(base === undefined ? {} : { base }),
    ...(runs && isTextOfRuns ? { runs } : {}),
    ...(note ? { note } : {}),
    ...(link === undefined ? {} : { link }),
    ...(source === undefined ? {} : { source }),
  }
}

function sheetFromUniver(
  sheet: Partial<IWorksheetData>,
  look: Look,
  arrays: SheetArrays,
): Sheet {
  const cells: Sheet["cells"] = {}
  const formulaAt = formulasOf(sheet)
  eachCell(sheet, (row, column, data) => {
    const cell = cellFromUniver(
      data,
      formulaAt(row, column, data),
      look,
      (formula, result) =>
        arrayOf(data, { row, column }, formula, result, arrays),
    )
    if (cell) (cells[row] ??= {})[column] = cell
  })
  const columnWidths: Sheet["columnWidths"] = {}
  const hiddenColumns: number[] = []
  const fileColumns: Record<number, number> = {}
  for (const [column, data] of Object.entries(sheet.columnData ?? {})) {
    if (typeof data?.w === "number") columnWidths[Number(column)] = data.w
    if (data?.hd === 1) hiddenColumns.push(Number(column))
    const origin: unknown = data?.custom?.origin
    if (typeof origin === "number") fileColumns[Number(column)] = origin
  }
  const fileRows: Record<number, FileRow> = {}
  const rows: NonNullable<Sheet["rows"]> = {}
  for (const [row, data] of Object.entries(sheet.rowData ?? {})) {
    if (typeof data?.custom?.width === "number")
      fileRows[Number(row)] = { ...data.custom } as FileRow
    // Univer fits the height of a row (`ia`) until the user sets it.
    const height = data?.ia === 0 ? data.h : undefined
    if (height !== undefined || data?.hd === 1)
      rows[Number(row)] = {
        ...(height === undefined ? {} : { height }),
        ...(data?.hd === 1 ? { hidden: true } : {}),
      }
  }
  const frozen = {
    rows: Math.max(sheet.freeze?.ySplit ?? 0, 0),
    columns: Math.max(sheet.freeze?.xSplit ?? 0, 0),
  }
  const { kept, origin } = (sheet.custom ?? {}) as SheetCustom
  const lines = linesOf(sheet)
  const isOriginal = origin !== undefined && sheet.id === sheetId(origin)
  const state = Object.entries(SHEET_STATES).find(
    ([, number]) => number === Number(sheet.hidden),
  )?.[0] as Sheet["state"]
  return {
    name: sheet.name ?? "Sheet",
    cells,
    columnWidths,
    merges: (sheet.mergeData ?? []).map(
      ({ startRow, endRow, startColumn, endColumn }) => ({
        startRow,
        endRow,
        startColumn,
        endColumn,
      }),
    ),
    ...(state ? { state } : {}),
    ...(Object.keys(rows).length > 0 ? { rows } : {}),
    ...(hiddenColumns.length > 0 ? { hiddenColumns } : {}),
    ...(frozen.rows > 0 || frozen.columns > 0 ? { frozen } : {}),
    ...(sheet.showGridlines === 0 ? { hidesGridlines: true } : {}),
    ...(sheet.tabColor
      ? { tabColor: colorOf(sheet.tabColor) ?? sheet.tabColor }
      : {}),
    ...(kept ? { kept } : {}),
    ...(lines ? { lines } : {}),
    ...(isOriginal ? { origin } : {}),
    ...(Object.keys(fileRows).length > 0 ? { fileRows, fileColumns } : {}),
  }
}

const runsIn = (
  data: Record<number, { custom?: unknown } | null> | undefined,
  count: number,
  max: number,
) => {
  const lines: (number | undefined)[] = []
  for (const [at, line] of Object.entries(data ?? {}))
    lines[Number(at)] = (line?.custom as { line?: number } | undefined)?.line
  // Without the gaps, which `forEach` would skip alike.
  return runsOf(Array.from(lines), count, max)
}

/** Where the rows and columns of the file are in a sheet, if it tells them. */
function linesOf(sheet: Partial<IWorksheetData>): Lines | undefined {
  const { counted } = (sheet.custom ?? {}) as SheetCustom
  if (!counted) return undefined
  return {
    rows: runsIn(
      sheet.rowData as Parameters<typeof runsIn>[0],
      counted.rows,
      MAX_ROWS,
    ),
    columns: runsIn(
      sheet.columnData as Parameters<typeof runsIn>[0],
      counted.columns,
      MAX_COLUMNS,
    ),
  }
}

/** The cells a `MOVE_CELLS` moved, or nothing when no rule can be about them. */
export function cellMoveOf(
  data: IWorkbookData,
  params: unknown,
): CellMove | undefined {
  const { fromRange, toRange, from, to } = params as MoveCells
  const inFile = (sheet: string, range: Merge): MovedCells => {
    const lines = linesOf(data.sheets[sheet] ?? {})
    const rows =
      lines &&
      spanInFile(lines.rows, { start: range.startRow, end: range.endRow })
    const columns =
      lines &&
      spanInFile(lines.columns, {
        start: range.startColumn,
        end: range.endColumn,
      })
    return {
      sheet,
      area:
        rows && columns
          ? {
              startRow: rows.start,
              endRow: rows.end,
              startColumn: columns.start,
              endColumn: columns.end,
            }
          : undefined,
    }
  }
  const move = {
    from: inFile(from.subUnitId, fromRange),
    to: inFile(to.subUnitId, toRange),
  }
  return (move.from.area ?? move.to.area) ? move : undefined
}

/** `moves` with one more, or without the last if that one takes it back. */
export function withMove(
  moves: readonly CellMove[],
  move: CellMove,
): CellMove[] {
  const last = moves.at(-1)
  return last &&
    isSameValue(last.from, move.to) &&
    isSameValue(last.to, move.from)
    ? moves.slice(0, -1)
    : [...moves, move]
}

/**
 * The workbook in a snapshot Univer saved, with what its array formulas fill
 * and the cells that were moved since it was opened.
 */
export function fromUniver(
  data: IWorkbookData,
  arrays?: UniverArrays,
  moves: readonly CellMove[] = [],
): Workbook {
  const kept = data.custom?.kept as KeptBook | undefined
  const look: Look = {
    styles: data.styles ?? {},
    font: {
      name: kept?.font?.name ?? EXCEL_FONT.name,
      size: kept?.font?.size ?? EXCEL_FONT.size,
    },
  }
  const sheets: Sheet[] = []
  for (const id of data.sheetOrder) {
    const sheet = data.sheets[id]
    if (!sheet) continue
    const { origin } = (sheet.custom ?? {}) as SheetCustom
    // A copy of a sheet may be from before or after a move in that one.
    const ids = [id, ...(origin === undefined ? [] : [sheetId(origin)])]
    const moved = moves
      .flatMap(({ from, to }) => [from, to])
      .flatMap((cells) =>
        cells.area && ids.includes(cells.sheet) ? [cells.area] : [],
      )
    sheets.push({
      ...sheetFromUniver(sheet, look, {
        ranges: arrays?.arrayFormulaRange?.[data.id]?.[id],
        data: arrays?.arrayFormulaCellData?.[data.id]?.[id],
      }),
      ...(moved.length > 0 ? { moved } : {}),
    })
  }
  const names = namesFromUniver(data)
  return {
    sheets,
    ...(names.length > 0 ? { names } : {}),
    ...(kept ? { kept } : {}),
    ...(data.dateSystem === DATE_1904 ? { date1904: true } : {}),
  }
}
