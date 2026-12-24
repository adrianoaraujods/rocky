/**
 * Converts between the plugin's [`Workbook`](./workbook.ts) and Univer's
 * workbook snapshot. Only types come from Univer (its enums are written as
 * the numbers they stand for), so this runs in tests without the editor.
 */
import type {
  DateSystem,
  ICellData,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
  LocaleType,
} from "@univerjs/presets"

import { moveFormula } from "./formula.ts"
import {
  type ArrayRange,
  type Cell,
  type CellStyle,
  type CellValue,
  type FileRow,
  type Link,
  type Merge,
  type Sheet,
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

function styleToUniver(style: CellStyle): IStyleData {
  return {
    ...(style.bold ? { bl: 1 } : {}),
    ...(style.italic ? { it: 1 } : {}),
    ...(style.color ? { cl: { rgb: style.color } } : {}),
    ...(style.fill ? { bg: { rgb: style.fill } } : {}),
    ...(style.align ? { ht: ALIGN[style.align] } : {}),
    ...(style.numberFormat ? { n: { pattern: style.numberFormat } } : {}),
  } as IStyleData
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
  // Univer moves this along with the cell when rows are added or sorted.
  const { source, link, array } = cell
  const error =
    !cell.f && typeof cell.v === "object" && isText(cell.s)
      ? cell.v.error
      : undefined
  if ([source, link, array, error].some((each) => each !== undefined))
    data.custom = {
      ...(source === undefined ? {} : { source }),
      ...(link && { link, linkText: cell.f ?? cell.v }),
      ...(array && { array }),
      ...(error && { error }),
    }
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

/** The snapshot Univer opens, for a workbook named `name`. */
export function toUniver(workbook: Workbook, name: string): IWorkbookData {
  const sheets: Record<string, Partial<IWorksheetData>> = {}
  const sheetOrder: string[] = []
  workbook.sheets.forEach((sheet, index) => {
    const id = sheetId(index)
    sheetOrder.push(id)
    const cellData: Record<number, Record<number, ICellData>> = {}
    let rows = 0
    let columns = 0
    for (const [row, cells] of Object.entries(sheet.cells)) {
      for (const [column, cell] of Object.entries(cells)) {
        ;(cellData[Number(row)] ??= {})[Number(column)] = cellToUniver(cell)
        rows = Math.max(rows, Number(row) + 1)
        columns = Math.max(columns, Number(column) + 1)
      }
    }
    for (const merge of sheet.merges) {
      rows = Math.max(rows, merge.endRow + 1)
      columns = Math.max(columns, merge.endColumn + 1)
    }
    sheets[id] = {
      id,
      name: sheet.name,
      rowCount: Math.max(rows + 20, MIN_ROWS),
      columnCount: Math.max(columns + 5, MIN_COLUMNS),
      defaultColumnWidth: DEFAULT_COLUMN_WIDTH,
      cellData,
      // Univer moves what is `custom` along with its row or column.
      columnData: {
        ...mapValues(sheet.fileColumns, (origin) => ({ custom: { origin } })),
        ...mapValues(sheet.columnWidths, (w, column) => {
          const origin = sheet.fileColumns?.[column]
          return { w, ...(origin === undefined ? {} : { custom: { origin } }) }
        }),
      },
      rowData: mapValues(sheet.fileRows, (row) => ({ custom: { ...row } })),
      mergeData: sheet.merges.map((merge) => ({ ...merge })),
    }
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
  }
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

function styleFromUniver(
  style: IStyleData | string | null | undefined | void,
  styles: IWorkbookData["styles"],
): CellStyle | undefined {
  const data = typeof style === "string" ? styles[style] : style
  if (!data) return undefined
  const result: CellStyle = {}
  if (data.bl === 1) result.bold = true
  if (data.it === 1) result.italic = true
  const color = colorOf(data.cl?.rgb)
  if (color && color !== "#000000") result.color = color
  const fill = colorOf(data.bg?.rgb)
  if (fill && fill !== "#ffffff") result.fill = fill
  if (data.ht === ALIGN.left) result.align = "left"
  else if (data.ht === ALIGN.center) result.align = "center"
  else if (data.ht === ALIGN.right) result.align = "right"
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

/** The arrays of one sheet. */
type SheetArrays = {
  ranges: Matrix<Merge> | undefined
  data: Matrix<ICellData> | undefined
}

/**
 * The range the array formula in a cell fills: as large as in the file, with
 * the results Univer has worked out since for as much of it as it filled.
 */
function arrayOf(
  { custom }: ICellData,
  row: number,
  column: number,
  { ranges, data }: SheetArrays,
): ArrayRange | undefined {
  const array = custom?.array as ArrayRange | undefined
  const range = ranges?.[row]?.[column]
  if (!array || !range) return array
  const filled = {
    rows: range.endRow - row + 1,
    columns: range.endColumn - column + 1,
  }
  const values: ArrayRange["values"] = {}
  for (let down = 0; down < array.rows; down++)
    for (let right = 0; right < array.columns; right++) {
      if (down === 0 && right === 0) continue
      const isFilled = down < filled.rows && right < filled.columns
      const result = data?.[row + down]?.[column + right]
      const value = isFilled
        ? result && valueOf(result)
        : array.values[down]?.[right]
      if (value !== undefined && value !== null)
        (values[down] ??= {})[right] = value
    }
  return { rows: array.rows, columns: array.columns, values }
}

function cellFromUniver(
  cell: ICellData,
  formula: string | undefined,
  styles: IWorkbookData["styles"],
  array: ArrayRange | undefined,
): Cell | undefined {
  const style = styleFromUniver(cell.s, styles)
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
  const link = linkOf(cell, f ?? value)
  if (value === undefined && !f && !style && !link && source === undefined)
    return undefined
  return {
    ...(value === undefined ? {} : { v: value }),
    ...(f ? { f } : {}),
    ...(f && array ? { array } : {}),
    ...(style ? { s: style } : {}),
    ...(link === undefined ? {} : { link }),
    ...(source === undefined ? {} : { source }),
  }
}

function sheetFromUniver(
  sheet: Partial<IWorksheetData>,
  styles: IWorkbookData["styles"],
  arrays: SheetArrays,
): Sheet {
  const cells: Sheet["cells"] = {}
  const formulaAt = formulasOf(sheet)
  eachCell(sheet, (row, column, data) => {
    const cell = cellFromUniver(
      data,
      formulaAt(row, column, data),
      styles,
      arrayOf(data, row, column, arrays),
    )
    if (cell) (cells[row] ??= {})[column] = cell
  })
  const columnWidths: Sheet["columnWidths"] = {}
  const fileColumns: Record<number, number> = {}
  for (const [column, data] of Object.entries(sheet.columnData ?? {})) {
    if (typeof data?.w === "number") columnWidths[Number(column)] = data.w
    const origin: unknown = data?.custom?.origin
    if (typeof origin === "number") fileColumns[Number(column)] = origin
  }
  const fileRows: Record<number, FileRow> = {}
  for (const [row, data] of Object.entries(sheet.rowData ?? {})) {
    if (typeof data?.custom?.width === "number")
      fileRows[Number(row)] = { ...data.custom } as FileRow
  }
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
    ...(Object.keys(fileRows).length > 0 ? { fileRows, fileColumns } : {}),
  }
}

/** The workbook in a snapshot Univer saved, with what its array formulas fill. */
export function fromUniver(
  data: IWorkbookData,
  arrays?: UniverArrays,
): Workbook {
  const sheets: Sheet[] = []
  for (const id of data.sheetOrder) {
    const sheet = data.sheets[id]
    if (sheet)
      sheets.push(
        sheetFromUniver(sheet, data.styles ?? {}, {
          ranges: arrays?.arrayFormulaRange?.[data.id]?.[id],
          data: arrays?.arrayFormulaCellData?.[data.id]?.[id],
        }),
      )
  }
  return {
    sheets,
    ...(data.dateSystem === DATE_1904 ? { date1904: true } : {}),
  }
}
