import { expect, it } from "vitest"

import { workbookFromRows } from "./workbook.ts"
import { parseCsv } from "./csv.ts"
import { tableOf } from "./sheet-table.ts"
import type { SheetTable, TableAnswer } from "./table-message.ts"
import type { Cell, Sheet, Workbook } from "./workbook.ts"
import { readXlsx, writeXlsx } from "./xlsx.ts"

/** A sheet from rows of cells; a plain value is a cell with that value. */
function sheet(
  name: string,
  rows: (Cell | string | number | null)[][],
  rest: Partial<Sheet> = {},
): Sheet {
  const cells: Sheet["cells"] = {}
  rows.forEach((row, at) =>
    row.forEach((cell, column) => {
      if (cell !== null)
        (cells[at] ??= {})[column] =
          typeof cell === "object" ? cell : { v: cell }
    }),
  )
  return { name, cells, columnWidths: {}, merges: [], ...rest }
}

/** The table of a workbook that was a file. */
async function fromFile(
  place: string,
  sheets: Sheet[],
  book: Partial<Workbook> = {},
): Promise<TableAnswer> {
  const bytes = await writeXlsx({ ...book, sheets })
  return tableOf(await readXlsx(bytes), "xlsx", place)
}

function shown(answer: TableAnswer): SheetTable {
  if (!("table" in answer)) throw new Error(JSON.stringify(answer))
  return answer.table
}

const texts = ({ rows }: SheetTable) =>
  rows.map(({ cells }) =>
    cells.map((cell) =>
      cell === null ? "" : cell === "merged" ? "<" : cell.text,
    ),
  )

it("shows the smallest rectangle with all content, blank lines inside it kept", async () => {
  const styled = { s: { fill: "#ffee00" } }
  const table = shown(
    await fromFile("", [
      sheet("Costs", [
        [styled],
        [null, null, "Item", null, 3],
        [],
        [null, "Tea", null, null, null, styled],
        [null, null, null, styled],
      ]),
    ]),
  )
  expect(table).toMatchObject({
    sheet: "Costs",
    cells: "B2:E4",
    place: "Costs!B2:E4",
  })
  expect(texts(table)).toEqual([
    ["", "Item", "", "3"],
    ["", "", "", ""],
    ["Tea", "", "", ""],
  ])
})

it("leaves out hidden rows and columns, and shows the first sheet that is not hidden", async () => {
  const table = shown(
    await fromFile("", [
      sheet("Secret", [["x"]], { state: "hidden" }),
      sheet(
        "Seen",
        [
          ["a", "b", "c"],
          ["d", "e", "f"],
          ["g", "h", "i"],
        ],
        { rows: { 1: { hidden: true } }, hiddenColumns: [1] },
      ),
    ]),
  )
  expect(texts(table)).toEqual([
    ["a", "c"],
    ["g", "i"],
  ])
  expect(table.columns).toHaveLength(2)
})

it("shows a range as it was asked for, and whole columns as far as they go", async () => {
  const sheets = [
    sheet("First", [["no"]]),
    sheet("A#1!B2", [[1, 2], [3, 4], [5]]),
  ]
  const range = shown(await fromFile("'A#1!B2'!B2:C4", sheets))
  expect(texts(range)).toEqual([
    ["4", ""],
    ["", ""],
    ["", ""],
  ])
  expect(range.place).toBe("'A#1!B2'!B2:C4")
  const columns = shown(await fromFile("'A#1!B2'!A:A", sheets))
  expect(texts(columns)).toEqual([["1"], ["3"], ["5"]])
  expect(shown(await fromFile("A1", sheets)).sheet).toBe("First")
})

it("shows the cells that a name stands for", async () => {
  const table = shown(
    await fromFile("total", [sheet("S", [["a", "b"]])], {
      names: [{ name: "Total", formula: "S!$B$1" }],
    }),
  )
  expect(texts(table)).toEqual([["b"]])
})

it("says what is missing, empty or hidden", async () => {
  const sheets = [
    sheet("Empty", [[{ s: { bold: true } }]]),
    sheet("Hidden", [["x"]], { rows: { 0: { hidden: true } } }),
  ]
  expect(await fromFile("", sheets)).toEqual({
    nothing: "empty",
    of: "sheet",
    name: "Empty",
  })
  expect(await fromFile("Hidden!B2:C3", sheets)).toEqual({
    nothing: "empty",
    of: "cells",
    name: "B2:C3",
  })
  expect(await fromFile("Hidden", sheets)).toEqual({
    nothing: "hidden",
    of: "sheet",
    name: "Hidden",
  })
  expect(await fromFile("Budget!A1", sheets)).toEqual({
    missing: "sheet",
    name: "Budget",
  })
  expect(await fromFile("Hidden!Total", sheets)).toEqual({
    missing: "range",
    name: "Total",
  })
  expect(tableOf(workbookFromRows([]), "csv", "")).toEqual({
    nothing: "empty",
    of: "file",
  })
})

it("shows numbers in their formats, results of formulas, and how cells look", async () => {
  const table = shown(
    await fromFile("", [
      sheet("S", [
        [
          { v: 1234.5, s: { numberFormat: '"$"#,##0.00' } },
          { v: 45292, s: { numberFormat: "yyyy-mm-dd" } },
          { v: -2, s: { numberFormat: "0;[Red]-0" } },
          { v: 7, f: "=3+4", s: { bold: true, italic: true, align: "left" } },
          { v: "", f: '=""' },
        ],
        [
          { v: true },
          { v: { error: "#N/A" } },
          {
            v: "Tea",
            s: { color: "#cc0000", fill: "#ffee00", align: "right" },
          },
          { v: 0.1 + 0.2 },
          { v: "x" },
        ],
      ]),
    ]),
  )
  expect(texts(table)).toEqual([
    ["$1,234.50", "2024-01-01", "-2", "7", ""],
    ["TRUE", "#N/A", "Tea", "0.3", "x"],
  ])
  const [first, second] = table.rows.map(({ cells }) => cells)
  expect(first?.[0]).toMatchObject({ align: "right", isNumber: true })
  expect(first?.[2]).toMatchObject({ look: { color: "#ff0000" } })
  expect(first?.[3]).toEqual({
    text: "7",
    look: { bold: true, italic: true },
    isNumber: true,
  })
  expect(second?.[2]).toEqual({
    text: "Tea",
    look: { color: "#cc0000" },
    fill: "#ffee00",
    align: "right",
  })
})

it("counts dates from 1904 in a workbook that does", async () => {
  const dated = [sheet("S", [[{ v: 1, s: { numberFormat: "yyyy-mm-dd" } }]])]
  const at = async (book: Partial<Workbook>) =>
    texts(shown(await fromFile("", dated, book)))
  expect(await at({ date1904: true })).toEqual([["1904-01-02"]])
})

it("shows what an array formula fills, and the parts of a text", async () => {
  const table = shown(
    await fromFile("", [
      sheet("S", [
        [
          {
            v: 2,
            f: "=B1:B2*2",
            array: { rows: 2, columns: 1, values: { 1: { 0: 4 } } },
          },
          {
            v: "so bold, not",
            s: { italic: true },
            runs: [
              { text: "so " },
              { text: "bold", font: { bold: true } },
              { text: ", not", font: { size: 11 } },
            ],
          },
        ],
      ]),
    ]),
  )
  expect(texts(table)).toEqual([
    ["2", "so bold, not"],
    ["4", ""],
  ])
  const cell = table.rows[0]?.cells[1]
  expect(cell).toMatchObject({
    parts: [
      { text: "so ", look: { italic: true } },
      { text: "bold", look: { bold: true } },
      { text: ", not" },
    ],
  })
  expect(cell).not.toHaveProperty("look")
})

it("merges cells over the rows and columns that show", async () => {
  const merges = [{ startRow: 0, endRow: 2, startColumn: 0, endColumn: 2 }]
  const sheets = [
    sheet("S", [["Title"], [], [], ["a", "b", "c"]], {
      merges,
      rows: { 1: { hidden: true } },
      hiddenColumns: [0],
    }),
  ]
  const whole = shown(await fromFile("", sheets))
  expect(whole.cells).toBe("A1:C4")
  expect(texts(whole)).toEqual([
    ["Title", "<"],
    ["<", "<"],
    ["b", "c"],
  ])
  expect(whole.rows[0]?.cells[0]).toMatchObject({ rowSpan: 2, columnSpan: 2 })
  // The part of it that a range has says the same.
  const part = shown(await fromFile("C3:C4", sheets))
  expect(texts(part)).toEqual([["Title"], ["c"]])
})

it("shows a .csv file as one sheet, its links as their text", () => {
  const { rows, format } = parseCsv(
    "Note,Cost\n[[Ideas|my ideas]],1.50\n,12%\n",
  )
  const workbook = workbookFromRows(rows, format)
  const table = shown(tableOf(workbook, "csv", ""))
  expect(table.sheet).toBeUndefined()
  expect(table.place).toBe("A1:B3")
  expect(texts(table)).toEqual([
    ["Note", "Cost"],
    ["my ideas", "1.5"],
    ["", "12%"],
  ])
})

it("shows a part of a sheet that is too large, and says how large it is", () => {
  const rows = Array.from({ length: 6000 }, (_, row) => [row, "x"])
  const { rows: made, total } = shown(
    tableOf({ sheets: [sheet("S", rows)] }, "xlsx", ""),
  )
  expect(made).toHaveLength(5000)
  expect(total).toEqual({ rows: 6000, columns: 2 })

  const wide = [Array.from({ length: 120 }, (_, column) => column)]
  const cut = shown(tableOf({ sheets: [sheet("S", wide)] }, "xlsx", ""))
  expect(cut.columns).toHaveLength(100)
  expect(cut.total).toEqual({ rows: 1, columns: 120 })
})
