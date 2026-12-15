import { describe, expect, it } from "vitest"

import {
  rowsFromWorkbook,
  usedSize,
  workbookFromRows,
  workbookKey,
} from "./workbook.ts"

describe("a workbook from CSV rows", () => {
  it("keeps plain numbers as numbers and everything else as text", () => {
    const { sheets } = workbookFromRows([
      ["Name", "Qty", "Code", "Ratio"],
      ["Tea", "12", "007", "1,5"],
    ])
    expect(sheets).toHaveLength(1)
    expect(sheets[0]?.cells[0]?.[0]).toEqual({ v: "Name" })
    expect(sheets[0]?.cells[1]?.[1]).toEqual({ v: 12 })
    expect(sheets[0]?.cells[1]?.[2]).toEqual({ v: "007" })
    expect(sheets[0]?.cells[1]?.[3]).toEqual({ v: "1,5" })
  })

  it("leaves empty fields out, and measures what is used", () => {
    const [sheet] = workbookFromRows([["a", "", "c"], [], ["", "", ""]]).sheets
    expect(sheet?.cells[0]).toEqual({ 0: { v: "a" }, 2: { v: "c" } })
    expect(sheet && usedSize(sheet)).toEqual({ rows: 1, columns: 3 })
  })
})

describe("CSV rows from a workbook", () => {
  it("writes the first sheet's values as shown, with TRUE and FALSE for booleans", () => {
    const rows = rowsFromWorkbook({
      sheets: [
        {
          name: "A",
          cells: {
            0: { 0: { v: "x" }, 2: { v: true } },
            2: { 1: { v: 6, f: "=A1*2" } },
          },
          columnWidths: {},
          merges: [],
        },
        {
          name: "B",
          cells: { 0: { 0: { v: "ignored" } } },
          columnWidths: {},
          merges: [],
        },
      ],
    })
    expect(rows).toEqual([
      ["x", "", "TRUE"],
      ["", "", ""],
      ["", "6", ""],
    ])
  })
})

describe("the key of a workbook", () => {
  const sheet = (result: number, input: number) => ({
    sheets: [
      {
        name: "A",
        cells: { 0: { 0: { v: input }, 1: { v: result, f: "=A1*2" } } },
        columnWidths: {},
        merges: [],
      },
    ],
  })

  it("ignores a formula's result but not an edit", () => {
    expect(workbookKey(sheet(2, 1))).toBe(workbookKey(sheet(99, 1)))
    expect(workbookKey(sheet(2, 1))).not.toBe(workbookKey(sheet(4, 2)))
  })
})
