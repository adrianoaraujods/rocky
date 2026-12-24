import { describe, expect, it } from "vitest"

import { fromUniver, toUniver } from "./univer-data.ts"
import type { Workbook } from "./workbook.ts"

const workbook: Workbook = {
  sheets: [
    {
      name: "Budget",
      cells: {
        0: {
          0: { v: "Item", s: { bold: true, fill: "#ffee00" } },
          1: {
            v: 3.5,
            s: {
              italic: true,
              color: "#cc0000",
              align: "right",
              numberFormat: "0.00",
            },
          },
        },
        1: {
          0: { v: true },
          1: { v: 7, f: "=B1*2" },
        },
      },
      columnWidths: { 0: 140 },
      merges: [{ startRow: 3, endRow: 3, startColumn: 0, endColumn: 2 }],
    },
    { name: "Empty", cells: {}, columnWidths: {}, merges: [] },
  ],
}

describe("Univer snapshots", () => {
  it("gives Univer cells with typed values, formulas and styles, and room to type", () => {
    const data = toUniver(workbook, "Budget.xlsx")
    expect(data.name).toBe("Budget.xlsx")
    expect(data.sheetOrder).toEqual(["sheet-1", "sheet-2"])
    const sheet = data.sheets["sheet-1"]
    expect(sheet?.name).toBe("Budget")
    expect(sheet?.cellData?.[0]?.[0]).toEqual({
      v: "Item",
      t: 1,
      s: { bl: 1, bg: { rgb: "#ffee00" } },
    })
    expect(sheet?.cellData?.[1]?.[0]).toEqual({ v: true, t: 3 })
    expect(sheet?.cellData?.[1]?.[1]).toEqual({
      v: 7,
      t: 2,
      f: "=B1*2",
      custom: { formula: "=B1*2" },
    })
    expect(sheet?.columnData?.[0]).toEqual({ w: 140 })
    expect(sheet?.mergeData).toEqual([
      { startRow: 3, endRow: 3, startColumn: 0, endColumn: 2 },
    ])
    expect(sheet?.rowCount).toBeGreaterThanOrEqual(100)
    expect(sheet?.columnCount).toBeGreaterThanOrEqual(26)
  })

  it("round-trips a workbook", () => {
    expect(fromUniver(toUniver(workbook, "Budget.xlsx"))).toEqual(workbook)
  })

  it("reads styles by id, colours in other notations and rich text", () => {
    const data = toUniver(
      { sheets: [{ name: "S", cells: {}, columnWidths: {}, merges: [] }] },
      "S",
    )
    data.styles = {
      st1: { bl: 1, cl: { rgb: "rgb(255, 0, 0)" }, bg: { rgb: "#fc0" } },
    }
    const sheet = data.sheets["sheet-1"]
    if (!sheet) throw new Error("no sheet")
    sheet.cellData = {
      0: {
        0: { v: "bold", s: "st1" },
        1: {
          p: {
            id: "d",
            documentStyle: {},
            body: { dataStream: "line one\rline two\r\n" },
          },
        },
        2: { v: "42", t: 2 },
        3: { s: { cl: { rgb: "#000000" } } },
      },
    }
    const [read] = fromUniver(data).sheets
    expect(read?.cells[0]?.[0]).toEqual({
      v: "bold",
      s: { bold: true, color: "#ff0000", fill: "#ffcc00" },
    })
    expect(read?.cells[0]?.[1]).toEqual({ v: "line one\nline two" })
    expect(read?.cells[0]?.[2]).toEqual({ v: 42 })
    // Black text is the default: not a style worth keeping.
    expect(read?.cells[0]?.[3]).toBeUndefined()
  })

  it("gives each cell of a filled-down formula its own", () => {
    const data = toUniver(
      { sheets: [{ name: "S", cells: {}, columnWidths: {}, merges: [] }] },
      "S",
    )
    const sheet = data.sheets["sheet-1"]
    if (!sheet) throw new Error("no sheet")
    sheet.cellData = {
      0: { 1: { v: 1, t: 2, f: "=A1*$C$1", si: "x" } },
      1: { 1: { v: 2, t: 2, si: "x" } },
      // Filled further to the right.
      2: { 2: { v: 3, t: 2, si: "x" } },
      // Nothing in the sheet has this one's text: its value is all there is.
      3: { 1: { v: 4, t: 2, si: "gone" } },
    }
    const cells = fromUniver(data).sheets[0]?.cells
    expect(cells?.[0]?.[1]).toEqual({ v: 1, f: "=A1*$C$1" })
    expect(cells?.[1]?.[1]).toEqual({ v: 2, f: "=A2*$C$1" })
    expect(cells?.[2]?.[2]).toEqual({ v: 3, f: "=B3*$C$1" })
    expect(cells?.[3]?.[1]).toEqual({ v: 4 })
  })

  it("reads booleans, errors and text as Univer has them once typed or worked out", () => {
    const data = toUniver(
      { sheets: [{ name: "S", cells: {}, columnWidths: {}, merges: [] }] },
      "S",
    )
    const sheet = data.sheets["sheet-1"]
    if (!sheet) throw new Error("no sheet")
    // Univer keeps a boolean as 1 or 0, and an error as text of type 1.
    sheet.cellData = {
      0: {
        0: { v: 1, t: 3 },
        1: { v: 0, t: 3 },
        2: { v: 1, t: 3, f: "=1=1" },
        3: { v: "TRUE", t: 3 },
        4: { v: "false", t: 3 },
        5: { v: 1, t: 2 },
      },
      1: {
        0: { v: "#N/A", t: 1 },
        1: { v: "#DIV/0!", t: 1, f: "=1/0" },
        // Text on purpose: typed after an apostrophe, or a formula's result.
        2: { v: "#N/A", t: 4 },
        3: { v: "TRUE", t: 1 },
        4: { v: 12, t: 1 },
      },
    }
    const cells = fromUniver(data).sheets[0]?.cells
    expect(cells?.[0]).toEqual({
      0: { v: true },
      1: { v: false },
      2: { v: true, f: "=1=1" },
      3: { v: true },
      4: { v: false },
      5: { v: 1 },
    })
    expect(cells?.[1]).toEqual({
      0: { v: { error: "#N/A" } },
      1: { v: { error: "#DIV/0!" }, f: "=1/0" },
      2: { v: "#N/A" },
      3: { v: "TRUE" },
      4: { v: "12" },
    })
  })

  it("tells Univer an error from text that reads like one", () => {
    const cells = { 0: { 0: { v: { error: "#N/A" } }, 1: { v: "#N/A" } } }
    const errors = {
      sheets: [{ name: "S", cells, columnWidths: {}, merges: [] }],
    }
    const data = toUniver(errors, "S")
    expect(data.sheets["sheet-1"]?.cellData?.[0]).toEqual({
      0: { v: "#N/A", t: 1, custom: { error: "#N/A" } },
      1: { v: "#N/A", t: 4 },
    })
    expect(fromUniver(data)).toEqual(errors)
  })

  it("keeps the link of a cell whose text is edited, unless the text was the address", () => {
    const link = { to: "https://example.com/" }
    const cells = {
      0: { 0: { v: "Site", link }, 1: { v: "https://example.com", link } },
    }
    const linked = {
      sheets: [{ name: "S", cells, columnWidths: {}, merges: [] }],
    }
    const data = toUniver(linked, "S")
    expect(fromUniver(data)).toEqual(linked)
    const row = data.sheets["sheet-1"]?.cellData?.[0]
    if (!row?.[0] || !row[1]) throw new Error("no cells")
    row[0].v = "Our site"
    row[1].v = "https://example.org"
    expect(fromUniver(data).sheets[0]?.cells[0]).toEqual({
      0: { v: "Our site", link },
      1: { v: "https://example.org" },
    })
  })
})
