/**
 * A sheet, or cells of one, as a table to look at in a note (#120). Pure, so it
 * is tested with files and without the editor.
 */
import { numfmt } from "@univerjs/presets"

import { EXCEL_FONT, styleFromExcel, themeColors } from "./excel-style.ts"
import type { FileKind } from "./file.ts"
import { MAX_COLUMNS, MAX_ROWS } from "./formula.ts"
import { csvLinkIn } from "./links.ts"
import {
  type Cells,
  readPlace,
  writeCells,
  writeSheetRange,
} from "./sheet-range.ts"
import type {
  TableAnswer,
  TableCell,
  TableRow,
  TextLook,
} from "./table-message.ts"
import type {
  Cell,
  CellStyle,
  DefaultFont,
  Sheet,
  Workbook,
} from "./workbook.ts"

/** What is shown of a larger table; its spreadsheet has the rest. */
const ROWS_SHOWN = 5000
const COLUMNS_SHOWN = 100
const CELLS_SHOWN = 100_000
const TEXT_SHOWN = 2000

/** The widest that a column is made for its text. */
const TEXT_CHARACTERS = 36

const DEFAULT_COLUMN_WIDTH = 64

/** The colours that a number format names; others it has as `#rrggbb`. */
const FORMAT_COLORS: Partial<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#00ff00",
  blue: "#0000ff",
  yellow: "#ffff00",
  magenta: "#ff00ff",
  cyan: "#00ffff",
}

/** What the formatter gives for a format, or a date, that it cannot make out. */
const NOT_SHOWN = /^#+$/

type Shown = { text: string; color?: string }

/** What a cell says, as the spreadsheet shows it. */
function shownOf({ v, s }: Cell, workbook: Workbook, kind: FileKind): Shown {
  if (v === undefined) return { text: "" }
  if (typeof v === "object") return { text: v.error }
  if (typeof v === "boolean") return { text: v ? "TRUE" : "FALSE" }
  if (typeof v === "string" && kind === "csv")
    return { text: csvLinkIn(v)?.shown ?? v }
  const usual = () =>
    typeof v === "string"
      ? v
      : kind === "csv"
        ? String(v)
        : numfmt.format("General", v, { locale: "en", throws: false })
  if (!s?.numberFormat) return { text: usual() }
  const text = numfmt.format(s.numberFormat, v, {
    locale: "en",
    throws: false,
    ...(workbook.date1904 ? { dateSystem: "date1904" } : {}),
  } as Parameters<typeof numfmt.format>[2])
  if (NOT_SHOWN.test(text)) return { text: usual() }
  let color: string | undefined
  try {
    const named = String(numfmt.formatColor(s.numberFormat, v) || "")
    color = FORMAT_COLORS[named.toLowerCase()] ?? (named || undefined)
  } catch {
    // A format without a colour that can be told.
  }
  return { text: text.trim(), ...(color ? { color } : {}) }
}

function lookOf(style: CellStyle | undefined): TextLook | undefined {
  if (!style) return undefined
  const { bold, italic, underline, strike, color } = style
  const look: TextLook = {
    ...(bold ? { bold } : {}),
    ...(italic ? { italic } : {}),
    ...(underline ? { underline } : {}),
    ...(strike ? { strike } : {}),
    ...(color ? { color } : {}),
  }
  return Object.keys(look).length > 0 ? look : undefined
}

const cut = (text: string) =>
  text.length > TEXT_SHOWN ? `${text.slice(0, TEXT_SHOWN)}…` : text

/** Makes the cells of a table from those of the workbook. */
function cellMaker(workbook: Workbook, kind: FileKind) {
  const theme = themeColors(workbook.kept?.theme)
  const font: DefaultFont = {
    name: workbook.kept?.font?.name ?? EXCEL_FONT.name,
    size: workbook.kept?.font?.size ?? EXCEL_FONT.size,
  }
  return (cell: Cell): TableCell | null => {
    const { v, s, runs } = cell
    const { text, color } = shownOf(cell, workbook, kind)
    if (text === "" && !s?.fill) return null
    const look = lookOf(color ? { ...s, color } : s)
    const align =
      s?.align ??
      (typeof v === "number"
        ? "right"
        : typeof v === "boolean" || typeof v === "object"
          ? "center"
          : "left")
    const parts = (text.length > TEXT_SHOWN ? undefined : runs)?.map((run) => {
      // One without a font has the cell's; another has nothing of it.
      const own = run.font
        ? lookOf(styleFromExcel({ font: run.font }, theme, font))
        : look
      return { text: run.text, ...(own ? { look: own } : {}) }
    })
    return {
      text: cut(text),
      ...(parts ? { parts } : look ? { look } : {}),
      ...(s?.fill ? { fill: s.fill } : {}),
      ...(align === "left" ? {} : { align }),
      ...(s?.verticalAlign ? { verticalAlign: s.verticalAlign } : {}),
      ...(typeof v === "number" ? { isNumber: true as const } : {}),
    }
  }
}

/** The cells of a sheet, those that an array formula fills included. */
export function filledCells({ cells }: Sheet): Sheet["cells"] {
  const filled: Sheet["cells"] = { ...cells }
  for (const [row, ofRow] of Object.entries(cells))
    for (const [column, { array }] of Object.entries(ofRow))
      for (const [down, results] of Object.entries(array?.values ?? {})) {
        const at = Number(row) + Number(down)
        const into = (filled[at] = { ...filled[at] })
        for (const [right, v] of Object.entries(results)) {
          const to = Number(column) + Number(right)
          into[to] = { ...into[to], v }
        }
      }
  return filled
}

/** Whether a cell has something of its own, beside how it looks. */
const hasContent = ({ v, f }: Cell) => (v === undefined ? !!f : v !== "")

/** The smallest rectangle with all content of a sheet, merged cells whole. */
function usedCells(
  sheet: Sheet,
  cells: Sheet["cells"],
  within: Cells,
): Cells | undefined {
  let used: Cells | undefined
  const add = (range: Cells) => {
    used = used
      ? {
          startRow: Math.min(used.startRow, range.startRow),
          endRow: Math.max(used.endRow, range.endRow),
          startColumn: Math.min(used.startColumn, range.startColumn),
          endColumn: Math.max(used.endColumn, range.endColumn),
        }
      : { ...range }
  }
  const isWithin = (row: number, column: number) =>
    row >= within.startRow &&
    row <= within.endRow &&
    column >= within.startColumn &&
    column <= within.endColumn
  for (const [rowKey, ofRow] of Object.entries(cells))
    for (const [columnKey, cell] of Object.entries(ofRow)) {
      const [row, column] = [Number(rowKey), Number(columnKey)]
      if (isWithin(row, column) && hasContent(cell))
        add({
          startRow: row,
          endRow: row,
          startColumn: column,
          endColumn: column,
        })
    }
  for (const merge of sheet.merges) {
    const first = cells[merge.startRow]?.[merge.startColumn]
    if (!first || !hasContent(first)) continue
    const part = {
      startRow: Math.max(merge.startRow, within.startRow),
      endRow: Math.min(merge.endRow, within.endRow),
      startColumn: Math.max(merge.startColumn, within.startColumn),
      endColumn: Math.min(merge.endColumn, within.endColumn),
    }
    if (part.startRow <= part.endRow && part.startColumn <= part.endColumn)
      add(part)
  }
  return used
}

/**
 * The cells of `within` to show: whole rows and columns go as far as there is
 * something in them. Nothing when there is nothing in any.
 */
export function filledPart(
  sheet: Sheet,
  cells: Sheet["cells"],
  within: Cells,
): Cells | undefined {
  const used = usedCells(sheet, cells, within)
  if (!used) return undefined
  const allRows = within.startRow === 0 && within.endRow === MAX_ROWS - 1
  const allColumns =
    within.startColumn === 0 && within.endColumn === MAX_COLUMNS - 1
  return {
    startRow: allRows ? used.startRow : within.startRow,
    endRow: allRows ? used.endRow : within.endRow,
    startColumn: allColumns ? used.startColumn : within.startColumn,
    endColumn: allColumns ? used.endColumn : within.endColumn,
  }
}

/** The lines from `start` to `end` that show, `most` at most, and how many do. */
function linesShown(
  start: number,
  end: number,
  most: number,
  isHidden: (line: number) => boolean,
) {
  const lines: number[] = []
  let count = 0
  for (let line = start; line <= end; line++) {
    if (isHidden(line)) continue
    count++
    if (lines.length < most) lines.push(line)
  }
  return { lines, count }
}

/** Where the first of `lines` is that is `line` or comes after it. */
function indexFrom(lines: readonly number[], line: number): number {
  let [low, high] = [0, lines.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((lines[middle] ?? 0) < line) low = middle + 1
    else high = middle
  }
  return low
}

const EVERYTHING: Cells = {
  startRow: 0,
  endRow: MAX_ROWS - 1,
  startColumn: 0,
  endColumn: MAX_COLUMNS - 1,
}

/** Characters that a column needs for a cell. */
function charactersOf({ text, look, isNumber }: TableCell): number {
  const wide = look?.bold ? 1.1 : 1
  if (isNumber) return Math.min(Math.ceil(text.length * wide), 60)
  const longest = text
    .split("\n")
    .reduce((most, line) => Math.max(most, line.length), 0)
  return Math.min(Math.ceil(longest * wide), TEXT_CHARACTERS)
}

/** What the link part `place` (after `#`) names in a workbook, as a table. */
export function tableOf(
  workbook: Workbook,
  kind: FileKind,
  place: string,
): TableAnswer {
  const { sheets } = workbook
  const named = workbook.names?.find(
    ({ name }) => name.toLowerCase() === place.toLowerCase(),
  )
  const range = readPlace(
    place,
    sheets.map(({ name }) => name),
    named?.formula,
  )
  if (range.missing) return range
  // One that is hidden shows only to who names it.
  const first = Math.max(
    sheets.findIndex(({ state }) => !state),
    0,
  )
  const sheet = sheets[range.sheet ?? first]
  if (!sheet) return { nothing: "empty", of: "file" }
  const name = kind === "csv" ? undefined : sheet.name
  const nothing = (why: "empty" | "hidden", cells?: Cells): TableAnswer =>
    cells
      ? { nothing: why, of: "cells", name: writeCells(cells) }
      : name === undefined
        ? { nothing: why, of: "file" }
        : { nothing: why, of: "sheet", name }

  const cells = filledCells(sheet)
  const within = range.cells ?? EVERYTHING
  const area = filledPart(sheet, cells, within)
  if (!area) return nothing("empty", range.cells)

  const hidden = new Set(sheet.hiddenColumns)
  const columns = linesShown(
    area.startColumn,
    area.endColumn,
    COLUMNS_SHOWN,
    (column) => hidden.has(column),
  )
  const rows = linesShown(
    area.startRow,
    area.endRow,
    Math.min(ROWS_SHOWN, Math.floor(CELLS_SHOWN / (columns.lines.length || 1))),
    (row) => sheet.rows?.[row]?.hidden === true,
  )
  if (rows.count === 0 || columns.count === 0)
    return nothing("hidden", range.cells)

  const make = cellMaker(workbook, kind)
  const made: TableRow[] = rows.lines.map((row) => {
    const height = sheet.rows?.[row]?.height
    const ofRow = cells[row]
    return {
      ...(height ? { height } : {}),
      cells: columns.lines.map((column) => {
        const cell = ofRow?.[column]
        return cell ? make(cell) : null
      }),
    }
  })
  for (const merge of sheet.merges) {
    const top = indexFrom(rows.lines, merge.startRow)
    const bottom = indexFrom(rows.lines, merge.endRow + 1)
    const left = indexFrom(columns.lines, merge.startColumn)
    const right = indexFrom(columns.lines, merge.endColumn + 1)
    if (top >= bottom || left >= right) continue
    for (let row = top; row < bottom; row++)
      made[row]?.cells.fill("merged", left, right)
    // What it says shows in the part of it that does.
    const from = cells[merge.startRow]?.[merge.startColumn]
    const shown = (from && make(from)) ?? { text: "" }
    const into = made[top]?.cells
    if (into)
      into[left] = {
        ...shown,
        ...(bottom - top > 1 ? { rowSpan: bottom - top } : {}),
        ...(right - left > 1 ? { columnSpan: right - left } : {}),
      }
  }

  const characters = columns.lines.map((_, index) =>
    made.reduce((most, row) => {
      const cell = row.cells[index]
      return cell && cell !== "merged" && !cell.columnSpan
        ? Math.max(most, charactersOf(cell))
        : most
    }, 0),
  )
  const isCut =
    rows.count > rows.lines.length || columns.count > columns.lines.length
  const usual = sheet.kept?.defaultColumnWidth
  return {
    table: {
      ...(name === undefined ? {} : { sheet: name }),
      cells: writeCells(area),
      place: writeSheetRange(
        { ...(name === undefined ? {} : { sheet: name }), cells: area },
        sheets.map((one) => one.name),
      ),
      columns: columns.lines.map((column, index) => ({
        width:
          sheet.columnWidths[column] ??
          (usual ? Math.round(usual * 7 + 5) : DEFAULT_COLUMN_WIDTH),
        characters: characters[index] ?? 0,
      })),
      rows: made,
      ...(isCut ? { total: { rows: rows.count, columns: columns.count } } : {}),
    },
  }
}
