import { expect, it } from "vitest"

import {
  readPlace,
  readSheetRange,
  writeCellPlace,
  writeSheetRange,
} from "./sheet-range.ts"

const SHEETS = ["Data", "My sheet", "It's", "A#1!B2", "Q1", "Wow!", "Año"]

const cells = (
  startRow: number,
  startColumn: number,
  endRow: number,
  endColumn: number,
) => ({ startRow, startColumn, endRow, endColumn })

it.each([
  ["", {}],
  ["Data", { sheet: 0 }],
  ["data", { sheet: 0 }],
  ["'My sheet'", { sheet: 1 }],
  ["My sheet", { sheet: 1 }],
  ["A1:C3", { cells: cells(0, 0, 2, 2) }],
  ["$c$3:a1", { cells: cells(0, 0, 2, 2) }],
  ["AA10", { cells: cells(9, 26, 9, 26) }],
  ["B:C", { cells: cells(0, 1, 1_048_575, 2) }],
  ["2:3", { cells: cells(1, 0, 2, 16_383) }],
  ["Data!A1:C3", { sheet: 0, cells: cells(0, 0, 2, 2) }],
  ["'My sheet'!A1", { sheet: 1, cells: cells(0, 0, 0, 0) }],
  ["My sheet!A1", { sheet: 1, cells: cells(0, 0, 0, 0) }],
  ["'It''s'!A1", { sheet: 2, cells: cells(0, 0, 0, 0) }],
  ["'A#1!B2'!C3", { sheet: 3, cells: cells(2, 2, 2, 2) }],
  // A sheet that is called as a cell is meant by its name, unless it has none.
  ["Q1", { sheet: 4 }],
  ["Q2", { cells: cells(1, 16, 1, 16) }],
  ["Wow!", { sheet: 5 }],
  ["Wow!!A1", { sheet: 5, cells: cells(0, 0, 0, 0) }],
  ["An\u0303o!A1", { sheet: 6, cells: cells(0, 0, 0, 0) }],
])("reads %j", (text, range) => {
  expect(readSheetRange(text, SHEETS)).toEqual(range)
})

it.each([
  ["Budget", { missing: "sheet", name: "Budget" }],
  ["Budget!A1", { missing: "sheet", name: "Budget" }],
  ["'Its'!A1", { missing: "sheet", name: "Its" }],
  ["Data!Total", { missing: "range", name: "Total" }],
  ["'My sheet'!", { missing: "range", name: "" }],
  ["Data!A1:XFE1", { missing: "range", name: "A1:XFE1" }],
  ["A1:B1048577", { missing: "range", name: "A1:B1048577" }],
  ["A1:B", { missing: "range", name: "A1:B" }],
])("says what of %j is not there", (text, missing) => {
  expect(readSheetRange(text, SHEETS)).toEqual(missing)
})

it("takes a word in a link of the workbook's own as Excel does", () => {
  const first = { cells: cells(0, 16, 0, 16) }
  expect(readPlace("Q1", SHEETS, undefined, true)).toEqual(first)
  expect(readPlace("Q1", SHEETS, undefined)).toEqual({ sheet: 4 })
  const named = { sheet: 0, cells: cells(1, 1, 1, 1) }
  expect(readPlace("Data", SHEETS, "Data!$B$2", true)).toEqual(named)
  expect(readPlace("Data", SHEETS, "Data!$B$2")).toEqual({ sheet: 0 })
  expect(readPlace("Total", SHEETS, "=Data!$B$2")).toEqual(named)
})

it.each([
  [{ sheet: "Budget" }, "Budget"],
  [{ sheet: "Budget", cells: cells(0, 0, 2, 2) }, "Budget!A1:C3"],
  [{ sheet: "My sheet", cells: cells(0, 0, 0, 0) }, "'My sheet'!A1"],
  [{ sheet: "It's" }, "'It''s'"],
  [{ sheet: "Q1" }, "'Q1'"],
  [{ sheet: "R1C1" }, "'R1C1'"],
  [{ sheet: "2024" }, "'2024'"],
  [{ sheet: "A#1!B2", cells: cells(2, 2, 2, 2) }, "'A#1!B2'!C3"],
  [{ cells: cells(0, 1, 1_048_575, 2) }, "B:C"],
  [{ cells: cells(1, 0, 2, 16_383) }, "2:3"],
])("writes %j as %s", (range, text) => {
  expect(writeSheetRange(range)).toBe(text)
})

it.each([
  ["Budget", "B4", cells(3, 1, 3, 1)],
  ["My 'own' sheet!", "B4:C5", cells(3, 1, 4, 2)],
])("names a cell of %s for a link to it", (sheet, range, expected) => {
  const place = writeCellPlace(sheet, range)
  expect(readSheetRange(place, ["Other", sheet])).toEqual({
    sheet: 1,
    cells: expected,
  })
  expect(writeCellPlace(null, range)).toBe(range)
})
