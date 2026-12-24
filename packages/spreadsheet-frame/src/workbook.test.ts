import { describe, expect, it } from "vitest"

import {
  rowsFromWorkbook,
  usedSize,
  workbookFromRows,
  workbookKey,
} from "./workbook.ts"
import type { Workbook } from "./workbook.ts"

const rowsOf = (rows: string[][]) => rows.map((fields) => ({ fields }))

describe("a workbook from CSV rows", () => {
  it("keeps plain numbers as numbers and everything else as text", () => {
    const { sheets } = workbookFromRows(
      rowsOf([
        ["Name", "Qty", "Code", "Ratio"],
        ["Tea", "12", "007", "1,5"],
      ]),
    )
    expect(sheets).toHaveLength(1)
    expect(sheets[0]?.cells[0]?.[0]).toEqual({ v: "Name" })
    expect(sheets[0]?.cells[1]?.[1]).toEqual({ v: 12 })
    expect(sheets[0]?.cells[1]?.[2]).toEqual({ v: "007" })
    expect(sheets[0]?.cells[1]?.[3]).toMatchObject({ v: "1,5" })
  })

  it("keeps a number's digits, and what it cannot hold exactly as text", () => {
    const [sheet] = workbookFromRows(
      rowsOf([
        ["1.50", "12345678901234567890", "1e5", "-0", "0.1000000000000000055"],
        ["0.30000000000000004", "123456789012345", "0.0000001", '"12"', "x"],
      ]),
    ).sheets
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

  it("reads TRUE and FALSE as booleans, in any case, and errors as errors", () => {
    const [sheet] = workbookFromRows(
      rowsOf([["TRUE", "false", '"TRUE"', "TRUE!", "#N/A", "#hash"]]),
    ).sheets
    expect(sheet?.cells[0]).toEqual({
      0: { v: true },
      1: { v: false, source: "false" },
      2: { v: true, source: '"TRUE"' },
      3: { v: "TRUE!" },
      4: { v: { error: "#N/A" } },
      5: { v: "#hash" },
    })
  })

  it("reads ISO dates, times, percentages and amounts as formatted numbers, when they show the same", () => {
    const [sheet] = workbookFromRows(
      rowsOf([
        ["2024-01-31", "09:30", "12.5%", "$5.50", "2024-01-31 12:00", "7%"],
        ["01/02/2024", "3/4", "24:75", "007%", "2024-02-30", "$1234"],
        ["9:05 PM", "36:00", "5€", "2024/1/31", "2024-01-31 10:30:05.250"],
      ]),
    ).sheets
    expect(sheet?.cells[0]).toEqual({
      0: { v: 45322, s: { numberFormat: "yyyy-mm-dd" } },
      1: {
        v: expect.closeTo(9.5 / 24, 12) as number,
        s: { numberFormat: "hh:mm" },
      },
      2: { v: 0.125, s: { numberFormat: "0.0%" } },
      3: { v: 5.5, s: { numberFormat: "$#,##0.00" } },
      4: { v: 45322.5, s: { numberFormat: "yyyy-mm-dd hh:mm" } },
      5: { v: 0.07, s: { numberFormat: "0%" } },
    })
    // Which is the day and which the month, or a text: it is not for Rocky to say.
    expect(Object.values(sheet?.cells[1] ?? {}).map((cell) => cell.v)).toEqual([
      "01/02/2024",
      "3/4",
      "24:75",
      "007%",
      "2024-02-30",
      "$1234",
    ])
    expect(sheet?.cells[2]).toEqual({
      0: {
        v: expect.closeTo(1265 / 1440, 12) as number,
        s: { numberFormat: "h:mm AM/PM" },
      },
      1: { v: 1.5, s: { numberFormat: "[h]:mm" } },
      2: { v: 5, s: { numberFormat: "#,##0€" } },
      3: { v: 45322, s: { numberFormat: "yyyy/m/d" } },
      4: {
        v: expect.closeTo(45322 + 37805.25 / 86400, 9) as number,
        s: { numberFormat: "yyyy-mm-dd hh:mm:ss.000" },
      },
    })
  })

  it("leaves empty fields out, and measures what is used", () => {
    const [sheet] = workbookFromRows(rowsOf([["a", "", "c"], []])).sheets
    expect(sheet?.cells[0]).toEqual({ 0: { v: "a" }, 2: { v: "c" } })
    expect(sheet && usedSize(sheet)).toEqual({ rows: 1, columns: 3 })
  })

  it("remembers what the file had where the cells do not tell", () => {
    const [sheet] = workbookFromRows([
      { fields: ["a", ""], end: "\r\n" },
      { fields: [""] },
    ]).sheets
    expect(sheet).toMatchObject({
      cells: { 0: { 0: { v: "a" } } },
      fileRows: { 0: { width: 2, end: "\r\n" }, 1: { width: 1 } },
      fileColumns: { 0: 0, 1: 1 },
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
            2: { 1: { v: 6, f: "=A1*2" }, 2: { v: { error: "#N/A" } } },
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
    expect(rows.map((row) => row.fields)).toEqual([
      ["x", "", "TRUE"],
      ["", "", ""],
      ["", "6", "#N/A"],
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

describe("CSV rows of a file whose columns changed", () => {
  const format = { separator: ",", rectangular: false } as const
  const fields = (sheet: Workbook["sheets"][number]) =>
    rowsFromWorkbook({ sheets: [sheet] }, format).map((row) => row.fields)
  const file = workbookFromRows(rowsOf([["t"], ["a", "b", ""], ["", "", ""]]))
    .sheets[0] as Workbook["sheets"][number]

  it("keeps cleared fields and empty rows", () => {
    expect(fields({ ...file, cells: { 1: { 0: { v: "a" } } } })).toEqual([
      [""],
      ["a", "", ""],
      ["", "", ""],
    ])
  })

  it("follows columns that were added or removed", () => {
    // The second column is gone; then one is added before the first.
    const cells = { 0: { 0: { v: "t" } }, 1: { 0: { v: "a" } } }
    expect(fields({ ...file, cells, fileColumns: { 0: 0, 1: 2 } })).toEqual([
      ["t"],
      ["a", ""],
      ["", ""],
    ])
    const moved = { 0: { 1: { v: "t" } }, 1: { 1: { v: "a" } } }
    expect(
      fields({ ...file, cells: moved, fileColumns: { 1: 0, 2: 1, 3: 2 } }),
    ).toEqual([
      ["", "t"],
      ["", "a", "", ""],
      ["", "", "", ""],
    ])
  })
})

describe("the key of a workbook", () => {
  it("ignores a formula's result but not an edit", () => {
    expect(workbookKey(sheetWith(2, 1))).toBe(workbookKey(sheetWith(99, 1)))
    expect(workbookKey(sheetWith(2, 1))).not.toBe(workbookKey(sheetWith(4, 2)))
  })
})
