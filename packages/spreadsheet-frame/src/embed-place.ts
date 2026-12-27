/**
 * What a note's embed has after `#` to show the cells selected in the editor.
 * Pure, so it is tested without the editor.
 */
import type { FileKind } from "./file.ts"
import { MAX_COLUMNS, MAX_ROWS } from "./formula.ts"
import { type Cells, writeSheetRange } from "./sheet-range.ts"
import { filledCells, filledPart } from "./sheet-table.ts"
import type { Sheet } from "./workbook.ts"

export type Selected = {
  /** The ranges selected, zero-based and inclusive. */
  selected: readonly Cells[]
  /** How large the editor's sheet is, which is not as large as Excel's. */
  size: { rows: number; columns: number }
  kind: FileKind
  /** The sheet's name, and those of all sheets. */
  name: string
  names: readonly string[]
  /** Reads the sheet out of the editor, which takes a while. */
  read(): Sheet | undefined
}

/** The place, or why there is none for an embed to name. */
export function embedPlace({
  selected,
  size,
  kind,
  name,
  names,
  read,
}: Selected): { place: string } | { problem: string } {
  const [range, ...others] = selected
  if (!range) return { problem: "No cells are selected." }
  if (others.length > 0)
    return { problem: "An embed shows one range of cells. Select only one." }
  const allRows = range.startRow === 0 && range.endRow >= size.rows - 1
  const allColumns =
    range.startColumn === 0 && range.endColumn >= size.columns - 1
  let cells: Cells | undefined = {
    startRow: range.startRow,
    endRow: allRows ? MAX_ROWS - 1 : range.endRow,
    startColumn: range.startColumn,
    endColumn: allColumns ? MAX_COLUMNS - 1 : range.endColumn,
  }
  if (allRows || allColumns) {
    const sheet = read()
    cells = sheet && filledPart(sheet, filledCells(sheet), cells)
  }
  if (!cells)
    return { problem: "There is nothing in the selected rows or columns." }
  // A `.csv` file has one sheet, which its links do not name.
  const sheet = kind === "csv" ? {} : { sheet: name }
  return { place: writeSheetRange({ ...sheet, cells }, names) }
}
