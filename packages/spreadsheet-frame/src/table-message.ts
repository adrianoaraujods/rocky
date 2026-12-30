/**
 * What the page answers when the app asks for a sheet as a table
 * (`serveTables`), which the app draws. It comes from a file, so the app takes
 * no part of it for HTML or CSS.
 */

export type TextLook = {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  /** `#rrggbb` */
  color?: string
}

export type TableCell = {
  text: string
  look?: TextLook
  /** The parts of the text, where they look different; `look` is not set then. */
  parts?: { text: string; look?: TextLook }[]
  /** Background, `#rrggbb`. */
  fill?: string
  /** Where it is not at the start. */
  align?: "center" | "right"
  /** Where it is not at the bottom. */
  verticalAlign?: "top" | "middle"
  /** Whether it is a number, which stays on one line. */
  isNumber?: true
  /** How many rows and columns that show a merged cell takes. */
  rowSpan?: number
  columnSpan?: number
}

export type TableRow = {
  /** In pixels, where it was set. */
  height?: number
  /** By column that shows: null is blank, "merged" part of a cell before it. */
  cells: (TableCell | "merged" | null)[]
}

export type SheetTable = {
  /** The sheet's name; a `.csv` file has none. */
  sheet?: string
  /** The cells as Excel writes them (`A1:C3`). */
  cells: string
  /** The sheet range, as a link to these cells has it after `#`. */
  place: string
  /** The columns that show: pixels in the file, and characters to make room for. */
  columns: { width: number; characters: number }[]
  rows: TableRow[]
  /** Set when there is more than can be shown: how many rows and columns that show there are. */
  total?: { rows: number; columns: number }
}

/** A sheet, and how a link names it after `#`. */
export type SheetName = { name: string; place: string }

export type TableAnswer =
  | { table: SheetTable }
  /** There is nothing to show: no content, or none that is not hidden. */
  | {
      nothing: "empty" | "hidden"
      of: "file" | "sheet" | "cells"
      name?: string
    }
  | { missing: "sheet" | "range"; name: string }
