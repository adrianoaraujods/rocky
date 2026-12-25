import ExcelJS from "exceljs"
import { describe, expect, it } from "vitest"

import { readXlsx, writeXlsx } from "./xlsx.ts"
import type { Workbook } from "./workbook.ts"
import { unzip } from "./zip-fixture.ts"

/** The cells B1 to B3 of the first sheet. */
const filled = (workbook: Workbook) =>
  [0, 1, 2].map((row) => workbook.sheets[0]?.cells[row]?.[1])

describe("an .xlsx file", () => {
  it("round-trips values, formulas, styles, widths and merges", async () => {
    const workbook: Workbook = {
      sheets: [
        {
          name: "Budget",
          cells: {
            0: {
              0: { v: "Item", s: { bold: true, fill: "#ffee00" } },
              1: { v: "Price", s: { bold: true, align: "right" } },
            },
            1: {
              0: { v: "Tea", s: { italic: true, color: "#cc0000" } },
              1: { v: 3.5, s: { numberFormat: "0.00" } },
            },
            2: {
              0: { v: true },
              1: { v: 7, f: "=B2*2" },
            },
          },
          columnWidths: { 0: 140 },
          merges: [{ startRow: 3, endRow: 3, startColumn: 0, endColumn: 2 }],
        },
        { name: "Empty", cells: {}, columnWidths: {}, merges: [] },
      ],
    }
    const bytes = await writeXlsx(workbook)
    // A zip archive: "PK" first.
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b])

    const read = await readXlsx(bytes)

    expect(read.sheets.map((sheet) => sheet.name)).toEqual(["Budget", "Empty"])
    const budget = read.sheets[0]
    expect(budget?.cells[0]?.[0]).toEqual({
      v: "Item",
      s: { bold: true, fill: "#ffee00" },
      base: 0,
    })
    expect(budget?.cells[0]?.[1]).toEqual({
      v: "Price",
      s: { bold: true, align: "right" },
      base: 1,
    })
    expect(budget?.cells[1]?.[0]).toEqual({
      v: "Tea",
      s: { italic: true, color: "#cc0000" },
      base: 2,
    })
    expect(budget?.cells[1]?.[1]).toEqual({
      v: 3.5,
      s: { numberFormat: "0.00" },
      base: 3,
    })
    expect(budget?.cells[2]?.[0]).toEqual({ v: true })
    expect(budget?.cells[2]?.[1]).toMatchObject({ f: "=B2*2" })
    expect(budget?.columnWidths[0]).toBeGreaterThan(130)
    expect(budget?.columnWidths[0]).toBeLessThan(150)
    expect(budget?.merges).toEqual([
      { startRow: 3, endRow: 3, startColumn: 0, endColumn: 2 },
    ])
  })

  it("reads what another tool wrote: dates, rich text, links, errors and formula results", async () => {
    const source = new ExcelJS.Workbook()
    const sheet = source.addWorksheet("Mixed")
    sheet.getCell("A1").value = new Date(Date.UTC(2024, 0, 31))
    sheet.getCell("A1").numFmt = "yyyy-mm-dd"
    sheet.getCell("B1").value = {
      richText: [{ text: "Hello " }, { text: "world", font: { bold: true } }],
    }
    sheet.getCell("C1").value = {
      text: "Rocky",
      hyperlink: "https://example.com",
    }
    sheet.getCell("D1").value = { error: "#DIV/0!" }
    sheet.getCell("E1").value = { formula: "SUM(1,2)", result: 3 }
    const bytes = new Uint8Array(await source.xlsx.writeBuffer())

    const read = await readXlsx(bytes)

    const row = read.sheets[0]?.cells[0]
    // 2024-01-31 is day 45322 since 1899-12-30, and keeps its date format.
    expect(row?.[0]).toEqual({
      v: 45322,
      s: { numberFormat: "yyyy-mm-dd" },
      base: 0,
    })
    expect(row?.[1]).toEqual({
      v: "Hello world",
      runs: [{ text: "Hello " }, { text: "world", font: { bold: true } }],
    })
    expect(row?.[2]).toEqual({
      v: "Rocky",
      link: { to: "https://example.com" },
    })
    expect(row?.[3]).toEqual({ v: { error: "#DIV/0!" } })
    expect(row?.[4]).toEqual({ v: 3, f: "=SUM(1,2)" })
  })

  it("reads each cell of a filled-down formula as its own, and saves it so", async () => {
    const source = new ExcelJS.Workbook()
    const sheet = source.addWorksheet("Q1 2024")
    sheet.getCell("A1").value = 1
    sheet.getCell("A2").value = 2
    sheet.getCell("A3").value = 3
    sheet.fillFormula("B1:B3", "A1*2+$A$1+'Q1 2024'!A1", [4, 7, 10])
    const bytes = new Uint8Array(await source.xlsx.writeBuffer())

    const read = await readXlsx(bytes)

    const expected = [
      { v: 4, f: "=A1*2+$A$1+'Q1 2024'!A1" },
      { v: 7, f: "=A2*2+$A$1+'Q1 2024'!A2" },
      { v: 10, f: "=A3*2+$A$1+'Q1 2024'!A3" },
    ]
    expect(filled(read)).toEqual(expected)
    expect(filled(await readXlsx(await writeXlsx(read)))).toEqual(expected)
  })

  it("reads the formula and the link of a cell that has both", async () => {
    const source = new ExcelJS.Workbook()
    const sheet = source.addWorksheet("S")
    // ExcelJS writes no such cell: A1 is made to put its link on B1.
    sheet.getCell("A1").value = { text: "x", hyperlink: "https://example.com" }
    Object.assign(sheet.getCell("A1").model, { address: "B1" })
    sheet.getCell("B1").value = { formula: "1+1", result: 2 }
    const bytes = new Uint8Array(await source.xlsx.writeBuffer())

    expect((await readXlsx(bytes)).sheets[0]?.cells[0]).toEqual({
      1: { v: 2, f: "=1+1", link: { to: "https://example.com" } },
    })
  })

  it("reads the value of a merged range once, so a sum counts it once", async () => {
    const source = new ExcelJS.Workbook()
    const sheet = source.addWorksheet("S")
    sheet.getCell("A1").value = 5
    sheet.mergeCells("A1:B2")
    const bytes = new Uint8Array(await source.xlsx.writeBuffer())

    const [read] = (await readXlsx(bytes)).sheets
    expect(read?.cells).toEqual({ 0: { 0: { v: 5 } } })
    expect(read?.merges).toHaveLength(1)
  })

  it("reads a formula in a date cell whose result is no date", async () => {
    const source = new ExcelJS.Workbook()
    const cell = source.addWorksheet("S").getCell("A1")
    cell.value = { formula: '"n/a"', result: "n/a" }
    cell.numFmt = "yyyy-mm-dd"
    const bytes = new Uint8Array(await source.xlsx.writeBuffer())

    // ExcelJS makes an invalid date of it.
    expect((await readXlsx(bytes)).sheets[0]?.cells[0]?.[0]).toEqual({
      v: "n/a",
      f: '="n/a"',
      base: 0,
      s: { numberFormat: "yyyy-mm-dd" },
    })
  })

  it("writes newer functions as Excel knows them, and reads them as typed", async () => {
    const f = '=TEXTJOIN("-",TRUE,A1:A2)'
    const sheet = { name: "S", columnWidths: {}, merges: [] }
    const bytes = await writeXlsx({
      sheets: [{ ...sheet, cells: { 0: { 1: { v: "1-2", f } } } }],
    })
    const files = await unzip(bytes)
    expect(files["xl/worksheets/sheet1.xml"]).toContain("_xlfn.TEXTJOIN(")
    expect((await readXlsx(bytes)).sheets[0]?.cells[0]?.[1]?.f).toBe(f)
  })

  it("reads a file with no sheets as an empty sheet, and refuses what is not a workbook", async () => {
    const empty = await readXlsx(new Uint8Array())
    expect(empty.sheets).toHaveLength(1)
    expect(empty.sheets[0]?.cells).toEqual({})

    await expect(
      readXlsx(new TextEncoder().encode("not a zip")),
    ).rejects.toThrow(/not an \.xlsx/i)
  })
})
