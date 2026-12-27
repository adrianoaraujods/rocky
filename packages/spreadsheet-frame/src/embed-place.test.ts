import { expect, it } from "vitest"

import { parseCsv } from "./csv.ts"
import { embedPlace } from "./embed-place.ts"
import { tableOf } from "./sheet-table.ts"
import { type Sheet, type Workbook, workbookFromRows } from "./workbook.ts"

const SIZE = { rows: 100, columns: 26 }

const cells = (
  startRow: number,
  startColumn: number,
  endRow = startRow,
  endColumn = startColumn,
) => ({ startRow, startColumn, endRow, endColumn })

function sheet(name: string, rows: (string | null)[][]): Sheet {
  const made: Sheet = { name, cells: {}, columnWidths: {}, merges: [] }
  rows.forEach((row, at) =>
    row.forEach((v, column) => {
      if (v !== null) (made.cells[at] ??= {})[column] = { v }
    }),
  )
  return made
}

const BUDGET = [
  [null, null, null, null],
  [null, "Item", "Cost", null],
  [null, "Tea", "4", "x"],
  [null, null, null, null],
  [null, "Milk", null, null],
]

const book = (...names: string[]): Workbook => ({
  sheets: names.map((name) => sheet(name, BUDGET)),
})

const placeIn = (
  workbook: Workbook,
  selected: ReturnType<typeof cells>[],
  name = "Budget",
  kind: "xlsx" | "csv" = "xlsx",
) =>
  embedPlace({
    selected,
    size: SIZE,
    kind,
    name,
    names: workbook.sheets.map((one) => one.name),
    read: () => workbook.sheets.find((one) => one.name === name),
  })

it("names exactly the cells selected, with the sheet quoted when needed", () => {
  const workbook = book("Budget", "My sheet's", "A1", "100% | #1!")
  expect(placeIn(workbook, [cells(0, 0, 2, 2)])).toEqual({
    place: "Budget!A1:C3",
  })
  expect(placeIn(workbook, [cells(1, 1)], "My sheet's")).toEqual({
    place: "'My sheet''s'!B2",
  })
  expect(placeIn(workbook, [cells(1, 1)], "A1")).toEqual({ place: "'A1'!B2" })
  expect(placeIn(workbook, [cells(1, 1)], "100% | #1!")).toEqual({
    place: "'100% | #1!'!B2",
  })
})

it("names the part with data of whole rows, columns or a whole sheet", () => {
  const workbook = book("Budget")
  const last = { row: SIZE.rows - 1, column: SIZE.columns - 1 }
  expect(placeIn(workbook, [cells(0, 1, last.row, 2)])).toEqual({
    place: "Budget!B2:C5",
  })
  // The blank row selected between those with data stays.
  expect(placeIn(workbook, [cells(1, 0, 3, last.column)])).toEqual({
    place: "Budget!B2:D4",
  })
  expect(placeIn(workbook, [cells(0, 0, last.row, last.column)])).toEqual({
    place: "Budget!B2:D5",
  })
  expect(placeIn(workbook, [cells(0, 8, last.row, 9)])).toEqual({
    problem: "There is nothing in the selected rows or columns.",
  })
})

it("names no sheet of a .csv file, and one range only", () => {
  const list = workbookFromRows(parseCsv("Tea,1\nMilk,2\n").rows)
  const name = list.sheets[0]?.name
  expect(placeIn(list, [cells(0, 0, 1, 0)], name, "csv")).toEqual({
    place: "A1:A2",
  })
  expect(placeIn(book("Budget"), [cells(0, 0), cells(2, 2)])).toEqual({
    problem: "An embed shows one range of cells. Select only one.",
  })
})

it("copies nothing that a sheet of another name would answer to", () => {
  const workbook = book("Budget", "Budget!A1")
  expect(placeIn(workbook, [cells(0, 0)])).toEqual({ place: "'Budget'!A1" })
  const answer = tableOf(workbook, "xlsx", "'Budget'!B2")
  expect(answer).toMatchObject({ table: { sheet: "Budget", cells: "B2" } })
})
