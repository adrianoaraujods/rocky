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
    expect(sheets[0]?.cells[1]?.[3]).toMatchObject({ v: "1,5" })
  })

  it("keeps a number's digits, and what it cannot hold exactly as text", () => {
    const [sheet] = workbookFromRows([
      ["1.50", "12345678901234567890", "1e5", "-0", "0.1000000000000000055"],
      ["0.30000000000000004", "123456789012345", "0.0000001", '"12"', "x"],
    ]).sheets
    expect(sheet?.cells[0]).toEqual({
      0: { v: 1.5, source: "1.50" },
      1: { v: "12345678901234567890" },
      2: { v: "1e5" },
      3: { v: "-0" },
      4: { v: "0.1000000000000000055" },
    })
    expect(sheet?.cells[1]).toEqual({
      0: { v: 0.30000000000000004 },
      1: { v: 123456789012345 },
      2: { v: 0.0000001, source: "0.0000001" },
      3: { v: 12, source: '"12"' },
      4: { v: "x" },
    })
  })

  it("leaves empty fields out, and measures what is used", () => {
    const [sheet] = workbookFromRows([["a", "", "c"], []]).sheets
    expect(sheet?.cells[0]).toEqual({ 0: { v: "a" }, 2: { v: "c" } })
    expect(sheet && usedSize(sheet)).toEqual({ rows: 1, columns: 3 })
  })

  it("remembers a row's empty last field, so an empty last row or column stays", () => {
    const [sheet] = workbookFromRows([
      ["a", ""],
      ["", ""],
    ]).sheets
    expect(sheet?.cells).toEqual({
      0: { 0: { v: "a" }, 1: { source: "" } },
      1: { 1: { source: "" } },
    })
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

const sheetWith = (result: number, input: number) => ({
  sheets: [
    {
      name: "A",
      cells: { 0: { 0: { v: input }, 1: { v: result, f: "=A1*2" } } },
      columnWidths: {},
      merges: [],
    },
  ],
})

describe("the key of a workbook", () => {
  it("ignores a formula's result but not an edit", () => {
    expect(workbookKey(sheetWith(2, 1))).toBe(workbookKey(sheetWith(99, 1)))
    expect(workbookKey(sheetWith(2, 1))).not.toBe(workbookKey(sheetWith(4, 2)))
  })
})
