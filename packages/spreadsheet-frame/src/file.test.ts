import ExcelJS from "exceljs"
import { describe, expect, it } from "vitest"

import {
  type Vault,
  fileKey,
  kindOf,
  openWorkbook,
  saveWorkbook,
} from "./file.ts"
import { arraysToUniver, fromUniver, toUniver } from "./univer-data.ts"
import type { Sheet, Workbook } from "./workbook.ts"
import { unzip, zip } from "./zip-fixture.ts"

function fakeVault(files: Record<string, string | Uint8Array>) {
  const written: Record<string, string | Uint8Array> = {}
  const vault: Vault = {
    read: async (path) => {
      const file = files[path]
      if (typeof file !== "string") throw new Error("not text")
      return file
    },
    readBytes: async (path) => {
      const file = files[path]
      return typeof file === "string"
        ? new TextEncoder().encode(file)
        : (file ?? new Uint8Array())
    },
    write: async (path, text) => {
      written[path] = text
    },
    writeBytes: async (path, bytes) => {
      written[path] = bytes
    },
  }
  return { vault, written }
}

/** `text` after `edit` in the editor: read, shown in Univer, and saved. */
async function editCsv(text: string, edit: (cells: Sheet["cells"]) => void) {
  const { vault, written } = fakeVault({ "a.csv": text })
  const { workbook, format } = await openWorkbook(vault, "a.csv", "csv")
  const shown = fromUniver(toUniver(workbook, "a.csv"))
  edit(shown.sheets[0]?.cells ?? {})
  const saved = fromUniver(toUniver(shown, "a.csv"))
  await saveWorkbook(vault, "a.csv", "csv", saved, format)
  return written["a.csv"]
}

describe("editing one cell of a .csv", () => {
  it.each([
    ["numbers", "id,x\n12345678901234567890,1.50\n007,1e5\n-0,+3\n"],
    ["quotes", 'id,x\n"Tea","1.50"\n"","say ""hi"""\n5" pipe,"a" b\n'],
    ["semicolons, CRLF and no final break", "id;x\r\n1,50;a\r\n2,5;b,c"],
    ["tabs", "id\tx\n1.0\ta;b\n"],
    [
      "booleans, errors, dates and signs",
      'id,x\nTRUE,false\n"TRUE",True\n#N/A,"#N/A"\n2024-01-31,10:30\n12%,$5\n=1+1, y\n',
    ],
    [
      "dates, times and amounts, also ones that are none",
      "id,x\n2024-01-31,2024-1-5\n2024-02-30,01/02/2024\n09:05,9:05:07\n24:30,2:1\n12.5%,007%\n-$5.50,$1234\n2024-01-31 10:30,2024-01-31T10:30\n3/4,1-2\n",
    ],
    ["empty last rows and columns", "id,x,\n1,2,\n,,\n"],
    ["mixed line breaks", "id,x\r\n1,2\n3,4\r\n5,6"],
    ["rows of different lengths", "id\n\na,b,c\n1.50\n2,,\n"],
  ])("changes nothing else: %s", async (_name, text) => {
    expect(await editCsv(text, () => {})).toBe(text)
    const edited = await editCsv(text, (cells) => {
      cells[0] = { ...cells[0], 0: { ...cells[0]?.[0], v: "edited" } }
    })
    expect(edited).toBe(text.replace(/^id/, "edited"))
  })

  it("keeps the field of a cell that is cleared", async () => {
    const saved = await editCsv("t\na,b,c\n1,2,3\n", (cells) => {
      delete cells[2]?.[2]
    })
    expect(saved).toBe("t\na,b,c\n1,2,\n")
  })

  it("writes an edited field anew, and keeps the fields that move", async () => {
    const saved = await editCsv('a;1.50\n"b";2.50\n', (cells) => {
      cells[2] = cells[1] ?? {}
      cells[1] = { 0: { v: "new; row" } }
      cells[0] = { ...cells[0], 1: { ...cells[0]?.[1], v: 3 } }
    })
    expect(saved).toBe('a;3\n"new; row";\n"b";2.50\n')
  })
})

describe("saving what a formatted number in a .csv shows", () => {
  // The values and formats Univer gives what is typed, or a formula works out.
  const day = 45_322 // 2024-01-31
  const second = 1 / 86_400
  it.each<[string, number, string, string]>([
    ["an ISO date", day, "yyyy-mm-dd", "2024-01-31"],
    ["a date typed the American way", day, "m/d/yyyy", "1/31/2024"],
    ["a date in words", day, "mmm d, yyyy", '"Jan 31, 2024"'],
    ["a date read back as another one", 45_293, "dd/mm/yyyy", "2024-01-02"],
    ["a day without its year", day, "m/d", "2024-01-31"],
    ["a date and time", day + 0.4375, "yyyy-mm-dd hh:mm", "2024-01-31 10:30"],
    [
      "seconds the format hides",
      day + 0.4375 + 5 * second,
      "yyyy-mm-dd",
      "2024-01-31 10:30:05",
    ],
    ["a time", 0.4375, "hh:mm", "10:30"],
    ["a time in the afternoon", 0.875, "h:mm AM/PM", "9:00 PM"],
    ["a lap time", 83.456 * second, "h:mm:ss", "0:01:23.456"],
    ["a duration of more than a day", 1.5, "[h]:mm", "36:00"],
    ["a duration the format cuts", 1.5, "hh:mm", "36:00:00"],
    ["a percentage", 0.12, "0%", "12%"],
    ["a percentage with decimals", 0.125, "0.00%", "12.50%"],
    ["a percentage the format rounds", 0.12345, "0.00%", "12.345%"],
    ["a third", 1 / 3, "0%", "33.3333333333333%"],
    ["money", -5.5, "$#,##0.00", "-$5.50"],
    ["thousands of money", 1234, "$#,##0", '"$1,234"'],
    ["money the format rounds", 5.125, "$#,##0.00", "$5.125"],
    ["money in another currency", 5, "#,##0€", "5€"],
    ["money, Excel's way", 9.5, "_($* #,##0.00_);_($* (#,##0.00)", "$9.50"],
    ["no money", 0, "$#,##0;-$#,##0;", "$0"],
    ["money with a locale, rounded", 5.125, "[$€-809]#,##0.00", "€5.125"],
    ["a rounded number", 1.255, "0.0", "1.255"],
    ["a grouped number", 1234, "#,##0", "1234"],
    ["a date past the calendar", 1e10, "yyyy-mm-dd", "10000000000"],
  ])("%s", async (_name, v, numberFormat, expected) => {
    for (const f of [undefined, "=B1"]) {
      const saved = await editCsv("id,x\n", (cells) => {
        cells[0] = {
          ...cells[0],
          1: { v, s: { numberFormat }, ...(f && { f }) },
        }
      })
      expect(saved).toBe(`id,${expected}\n`)
      // Untouched, it comes back as it is.
      expect(await editCsv(saved as string, () => {})).toBe(saved)
    }
  })

  it("follows a format that is taken off or put on", async () => {
    const saved = await editCsv("2024-01-31,0.5,1.50\n", (cells) => {
      const row = cells[0] ?? {}
      if (row[0]) delete row[0].s
      if (row[1]) row[1].s = { numberFormat: "0%" }
      if (row[2]) row[2].s = { bold: true, numberFormat: "0.0" }
    })
    expect(saved).toBe("45322,50%,1.50\n")
  })
})

/** The first sheet of the .xlsx `fill` makes, once Rocky has opened and saved it. */
async function resaveXlsx(fill: (sheet: ExcelJS.Worksheet) => void) {
  const source = new ExcelJS.Workbook()
  fill(source.addWorksheet("S"))
  const { vault, written } = fakeVault({
    "a.xlsx": new Uint8Array(await source.xlsx.writeBuffer()),
  })
  const { workbook } = await openWorkbook(vault, "a.xlsx", "xlsx")
  const saved = fromUniver(toUniver(workbook, "a.xlsx"))
  await saveWorkbook(vault, "a.xlsx", "xlsx", saved)
  const result = new ExcelJS.Workbook()
  await result.xlsx.load(written["a.xlsx"] as unknown as ArrayBuffer)
  return result.getWorksheet("S") as ExcelJS.Worksheet
}

describe("saving an .xlsx", () => {
  it.each<[string, ExcelJS.CellValue, string?]>([
    ["TRUE", true],
    ["FALSE", false],
    ["an error", { error: "#N/A" }],
    ["text that reads like an error", "#N/A"],
    ["text that reads like a boolean", "TRUE"],
    ["text that reads like a number", "007"],
    ["text that reads like a formula", "=1+1"],
    ["a number too long for Excel, as text", "12345678901234567890"],
    ["a date", new Date(Date.UTC(2024, 0, 31)), "yyyy-mm-dd"],
    [
      "a date with a time",
      new Date(Date.UTC(2024, 0, 31, 13, 45)),
      "d/m/yy h:mm",
    ],
    ["a duration", new Date(Date.UTC(1899, 11, 31, 12)), "[h]:mm"],
    ["a percentage", 0.255, "0.0%"],
    ["an amount of money", 1234.5, '"$"#,##0.00'],
    ["text in a text cell", "12", "@"],
    ["the longest text", "x".repeat(32_767)],
    ["line breaks and spaces", " one\n\ntwo \n"],
    ["a link", { text: "Site", hyperlink: "https://example.com/?a=1&b=2" }],
    [
      "a link with a number for text",
      { text: "42", hyperlink: "mailto:a@example.com" },
    ],
    ["a formula with text", { formula: '"0"&"12"', result: "012" }],
    ["a formula with TRUE", { formula: "1=1", result: true } as never],
    [
      "a formula with an error",
      { formula: "NA()", result: { error: "#N/A" } } as never,
    ],
    [
      "a formula with a date",
      { formula: "TODAY()", result: new Date(Date.UTC(2024, 0, 31)) },
      "yyyy-mm-dd",
    ],
  ])("keeps %s", async (_name, value, numFmt) => {
    const sheet = await resaveXlsx((source) => {
      source.getCell("A1").value = value
      if (numFmt) source.getCell("A1").numFmt = numFmt
    })
    expect(sheet.getCell("A1").value).toEqual(value)
    expect(sheet.getCell("A1").numFmt).toBe(numFmt)
  })

  it("keeps the result of a formula that is FALSE or 0", async () => {
    const sheet = await resaveXlsx((source) => {
      source.getCell("A1").value = { formula: "1=2", result: false } as never
      source.getCell("A2").value = { formula: "1-1", result: 0 }
    })
    expect(sheet.getCell("A1").result).toBe(false)
    expect(sheet.getCell("A2").result).toBe(0)
  })

  it("keeps an empty text that has a link as empty text, with the link", async () => {
    const sheet = await resaveXlsx((source) => {
      source.getCell("A1").value = {
        text: "x",
        hyperlink: "https://example.com",
      }
      Object.assign(source.getCell("A1").model, { text: "" })
    })
    expect(sheet.getCell("A1").value).toEqual({
      text: "",
      hyperlink: "https://example.com",
    })
  })

  it("keeps the text of rich text", async () => {
    const sheet = await resaveXlsx((source) => {
      source.getCell("A1").value = {
        richText: [{ text: "00" }, { text: "7\n", font: { bold: true } }],
      }
    })
    expect(sheet.getCell("A1").value).toBe("007\n")
  })
})

const SHEET = "xl/worksheets/sheet1.xml"
const RELS = "xl/worksheets/_rels/sheet1.xml.rels"
const HYPERLINK =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"

/**
 * The files in an .xlsx after Rocky has opened it, made `edit` in the editor
 * and saved it. It has what `fill` puts in it, with its files changed by `change`.
 */
async function editXlsx(
  fill: (sheet: ExcelJS.Worksheet) => void,
  change: (files: Record<string, string>) => void,
  edit: (sheet: Sheet) => void = () => {},
) {
  const source = new ExcelJS.Workbook()
  fill(source.addWorksheet("S"))
  const files = await unzip(new Uint8Array(await source.xlsx.writeBuffer()))
  change(files)
  const { vault, written } = fakeVault({ "a.xlsx": zip(files) })
  const { workbook } = await openWorkbook(vault, "a.xlsx", "xlsx")
  const shown = fromUniver(toUniver(workbook, "a.xlsx"))
  for (const sheet of shown.sheets.slice(0, 1)) edit(sheet)
  const saved = fromUniver(toUniver(shown, "a.xlsx"), arraysToUniver(shown))
  await saveWorkbook(vault, "a.xlsx", "xlsx", saved)
  return { files: await unzip(written["a.xlsx"] as Uint8Array), shown }
}

/** The cells in a sheet's XML: attributes and content, by address. */
const cellsIn = (xml = "") =>
  Object.fromEntries(
    [...xml.matchAll(/<c r="(\w+)"([^>]*?)(?:\/>|>(.*?)<\/c>)/g)].map(
      ([, address, , content = ""]) => [address, content],
    ),
  )

/** The attributes of the elements called `name`. */
const attributesIn = (xml: string | undefined, name: string) =>
  [...(xml ?? "").matchAll(new RegExp(`<${name} ([^>]*?)/>`, "g"))].map(
    ([, attributes = ""]) =>
      Object.fromEntries(
        [...attributes.matchAll(/([\w:]+)="([^"]*)"/g)].map(
          ([, key, value]) => [key, value],
        ),
      ),
  )

describe("links in an .xlsx", () => {
  /** What is saved of links, given as the element's attributes and target. */
  async function resaveLinks(
    links: { attributes: string; target?: string }[],
    edit?: (sheet: Sheet) => void,
  ) {
    const { files } = await editXlsx(
      (sheet) => {
        sheet.getCell("A1").value = "Site"
        sheet.getCell("A2").value = 5
        sheet.getCell("A3").value = { formula: "A2*2", result: 10 }
        sheet.getCell("C1").value = true
      },
      (parts) => {
        const elements = links.map(
          ({ attributes, target }, index) =>
            `<hyperlink ${attributes}${target ? ` r:id="rId${index + 1}"` : ""}/>`,
        )
        parts[SHEET] = (parts[SHEET] ?? "").replace(
          "<pageMargins",
          `<hyperlinks>${elements.join("")}</hyperlinks><pageMargins`,
        )
        const rels = links.map(({ target }, index) =>
          target
            ? `<Relationship Id="rId${index + 1}" Type="${HYPERLINK}" Target="${target}" TargetMode="External"/>`
            : "",
        )
        parts[RELS] =
          `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`
      },
      edit,
    )
    const targets = new Map(
      attributesIn(files[RELS], "Relationship").map((rel) => [
        rel.Id,
        rel.Target,
      ]),
    )
    return attributesIn(files[SHEET], "hyperlink").map(
      ({ "r:id": id, ...rest }) => ({
        ...rest,
        ...(id ? { target: targets.get(id) } : {}),
      }),
    )
  }

  it.each([
    [
      "a place in a page",
      { ref: "A1", location: "top" },
      "https://example.com/a?b=1&amp;c=2",
    ],
    [
      "a place in another workbook",
      { ref: "A1", location: "'My sheet'!B2" },
      "../Other%20book.xlsx",
    ],
    ["a place in this workbook", { ref: "A1", location: "'My &amp; S'!A1:B9" }],
    ["a named place", { ref: "A2", location: "Total" }],
    [
      "a tooltip",
      { ref: "A1", tooltip: "&lt;See&gt; &quot;this&quot;" },
      "https://example.com",
    ],
    ["a number", { ref: "A2" }, "https://example.com"],
    ["a formula", { ref: "A3", tooltip: "Tip" }, "https://example.com"],
    ["a boolean", { ref: "C1" }, "mailto:a@example.com"],
    ["an empty cell", { ref: "D9" }, "https://example.com"],
    ["a range", { ref: "A1:C4", location: "S!A1" }],
    ["an address ending in a hash", { ref: "A1" }, "https://example.com/#"],
  ])("keeps the link of %s", async (_name, attributes, target?: string) => {
    const written = Object.entries(attributes)
      .map(([key, value]) => `${key}="${value}"`)
      .join(" ")
    expect(
      await resaveLinks([
        { attributes: written, ...(target === undefined ? {} : { target }) },
      ]),
    ).toEqual([{ ...attributes, ...(target === undefined ? {} : { target }) }])
  })

  it("keeps them apart, and with cells that move or change", async () => {
    const saved = await resaveLinks(
      [
        { attributes: 'ref="A1" location="x"', target: "https://a.example" },
        { attributes: 'ref="A2" location="S!A1"' },
        { attributes: 'ref="A3"', target: "https://b.example" },
      ],
      ({ cells }) => {
        cells[4] = cells[2] ?? {}
        delete cells[2]
        cells[1] = { 0: { ...cells[1]?.[0], v: 6 } }
      },
    )
    expect(saved).toEqual([
      { ref: "A1", location: "x", target: "https://a.example" },
      { ref: "A2", location: "S!A1" },
      { ref: "A5", target: "https://b.example" },
    ])
  })

  it("keeps the rest of a range's link when a cell of it goes or a row comes in", async () => {
    const attributes = 'ref="A1:B4" location="S!A1"'
    expect(
      await resaveLinks([{ attributes }], ({ cells }) => {
        delete cells[0]?.[0]
      }),
    ).toEqual([
      { ref: "B1:B4", location: "S!A1" },
      { ref: "A2:A4", location: "S!A1" },
    ])
    expect(
      await resaveLinks([{ attributes }], ({ cells }) => {
        cells[4] = cells[3] ?? {}
        cells[3] = {}
      }),
    ).toEqual([
      { ref: "A1:B3", location: "S!A1" },
      { ref: "A5:B5", location: "S!A1" },
    ])
  })

  it("reads a link of whole columns where the sheet is used", async () => {
    expect(
      await resaveLinks([{ attributes: 'ref="A1:XFD1048576" location="x"' }]),
    ).toEqual([{ ref: "A1:C3", location: "x" }])
  })

  it("opens a file whose link has no address", async () => {
    expect(await resaveLinks([{ attributes: 'ref="A1" r:id="rId9"' }])).toEqual(
      [],
    )
  })
})

describe("array formulas in an .xlsx", () => {
  const fill = (sheet: ExcelJS.Worksheet) => {
    for (const [index, value] of [1, 2, 3].entries())
      sheet.getCell(index + 1, 1).value = value
    sheet.getCell("C1").value = {
      formula: "SUM(A1:A3*A1:A3)",
      result: 14,
      shareType: "array",
      ref: "C1",
    } as ExcelJS.CellFormulaValue
    sheet.getCell("D1").value = {
      formula: "A1:A3*2",
      result: 2,
      shareType: "array",
      ref: "D1:D3",
    } as ExcelJS.CellFormulaValue
    sheet.getCell("D2").value = 4
    sheet.getCell("D3").value = 6
    sheet.getCell("D3").numFmt = "0.0"
  }

  it("keeps them, with their ranges and results", async () => {
    const { files, shown } = await editXlsx(
      fill,
      () => {},
      ({ cells }) => {
        cells[8] = { 0: { v: "edited" } }
      },
    )
    expect(cellsIn(files[SHEET])).toMatchObject({
      C1: '<f t="array" ref="C1">SUM(A1:A3*A1:A3)</f><v>14</v>',
      D1: '<f t="array" ref="D1:D3">A1:A3*2</f><v>2</v>',
      D2: "<v>4</v>",
      D3: "<v>6</v>",
    })
    // Values of their own there would keep Univer from filling the range.
    expect(shown.sheets[0]?.cells[1]?.[3]).toBeUndefined()
    expect(shown.sheets[0]?.cells[2]?.[3]).toEqual({
      s: { numberFormat: "0.0" },
    })
  })

  it("moves them with their cell", async () => {
    const { files } = await editXlsx(
      fill,
      () => {},
      ({ cells }) => {
        cells[5] = { 1: cells[0]?.[3] ?? {} }
        delete cells[0]?.[3]
      },
    )
    expect(cellsIn(files[SHEET])).toMatchObject({
      B6: '<f t="array" ref="B6:B8">A1:A3*2</f><v>2</v>',
      B7: "<v>4</v>",
      B8: "<v>6</v>",
    })
  })

  it("keeps what is typed in the range of one", async () => {
    const { files } = await editXlsx(
      fill,
      () => {},
      ({ cells }) => {
        cells[1] = { ...cells[1], 3: { v: "mine" } }
      },
    )
    const cells = cellsIn(files[SHEET])
    expect(cells.D1).toBe('<f t="array" ref="D1">A1:A3*2</f><v>2</v>')
    expect(cells.D2).toMatch(/^<v>\d+<\/v>$/)
    expect(cells.D3).toBe("")
  })

  /** `{=A1:A3*2}` in A1:A3, once Univer has `formula`, `v` and a range of `filled`. */
  function recalculated(formula: string, v: number, filled: number[]) {
    const values = { 1: { 0: 4 }, 2: { 0: 6 } }
    const workbook: Workbook = {
      sheets: [
        {
          name: "S",
          cells: {
            0: {
              0: {
                v: 2,
                f: "=B1:B3*2",
                array: { rows: 3, columns: 1, values },
              },
            },
          },
          columnWidths: {},
          merges: [],
        },
      ],
    }
    const data = toUniver(workbook, "S")
    const cell = data.sheets["sheet-1"]?.cellData?.[0]?.[0]
    if (!cell) throw new Error("no cell")
    Object.assign(cell, { f: formula, v })
    const range = {
      startRow: 0,
      endRow: filled.length - 1,
      startColumn: 0,
      endColumn: 0,
    }
    const read = fromUniver(data, {
      arrayFormulaRange: {
        workbook: { "sheet-1": filled.length > 1 ? { 0: { 0: range } } : {} },
      },
      arrayFormulaCellData: {
        workbook: {
          "sheet-1": Object.fromEntries(
            filled.map((value, row) => [row, { 0: { v: value, t: 2 } }]),
          ),
        },
      },
    })
    return { workbook, read, array: read.sheets[0]?.cells[0]?.[0]?.array }
  }
  const column = (...values: unknown[]) => ({
    rows: values.length + 1,
    columns: 1,
    values: Object.fromEntries(
      values.map((value, index) => [index + 1, { 0: value }]),
    ),
  })
  const error = { error: "#N/A" }

  it.each<[string, string, number, number[], unknown]>([
    ["the same range", "=B1:B3*2", 1, [1, 2, 3], column(2, 3)],
    ["a larger one", "=B1:B4*2", 1, [1, 2, 3, 4], column(2, 3, 4)],
    ["a smaller one", "=B1:B2*2", 1, [1, 2], column(2, error)],
    ["a single result", "=B1*2", 9, [], column(9, 9)],
    ["no new result yet", "=C1:C3*2", 2, [], column(4, 6)],
    ["another formula's range", "=B1:B2*3", 1, [1, 2], column(2)],
    ["another formula's single result", "=SUM(B1:B3)", 2, [], column()],
  ])(
    "takes the results Univer has since: %s",
    (_name, formula, v, filled, expected) => {
      expect(recalculated(formula, v, filled).array).toEqual(expected)
    },
  )

  it("takes new results alone for no edit", () => {
    const { workbook, read } = recalculated("=B1:B3*2", 1, [1, 2, 3])
    expect(fileKey(read, "xlsx")).toBe(fileKey(workbook, "xlsx"))
  })

  it("has room in the sheet for all of a range", () => {
    const cell = { f: "=X", array: { rows: 500, columns: 40, values: {} } }
    const sheet = {
      name: "S",
      cells: { 0: { 0: cell } },
      columnWidths: {},
      merges: [],
    }
    const shown = toUniver({ sheets: [sheet] }, "S").sheets["sheet-1"]
    expect(shown?.rowCount).toBeGreaterThanOrEqual(500)
    expect(shown?.columnCount).toBeGreaterThanOrEqual(40)
  })
})

describe("an .xlsx that counts days from 1904", () => {
  it.each(["1", "true"])("stays one, with its numbers (%s)", async (flag) => {
    const { files, shown } = await editXlsx(
      (sheet) => {
        sheet.getCell("A1").value = 43_860.5
        sheet.getCell("A1").numFmt = "yyyy-mm-dd"
        sheet.getCell("A2").value = 1.5
        sheet.getCell("A2").numFmt = "[h]:mm"
        sheet.getCell("A3").value = { formula: "A1+1", result: 43_861.5 }
        sheet.getCell("A3").numFmt = "d/m/yy"
      },
      (parts) => {
        const book = parts["xl/workbook.xml"] ?? ""
        parts["xl/workbook.xml"] = book.replace(
          "<workbookPr ",
          `<workbookPr date1904="${flag}" `,
        )
      },
    )
    expect(cellsIn(files[SHEET])).toEqual({
      A1: "<v>43860.5</v>",
      A2: "<v>1.5</v>",
      A3: "<f>A1+1</f><v>43861.5</v>",
    })
    expect(files["xl/workbook.xml"]).toContain('date1904="1"')
    // Univer shows and works out dates by it.
    expect(toUniver(shown, "S").dateSystem).toBe("date1904")
  })
})

describe("numbers in an .xlsx", () => {
  it("keeps every digit of a date and its time", async () => {
    const { files } = await editXlsx(
      (sheet) => {
        sheet.getCell("A1").value = 45322.12345678912
        sheet.getCell("A1").numFmt = "yyyy-mm-dd"
      },
      () => {},
    )
    expect(cellsIn(files[SHEET]).A1).toBe("<v>45322.12345678912</v>")
  })
})

describe("formats of empty cells in an .xlsx", () => {
  it("keeps them", async () => {
    const { files } = await editXlsx(
      (sheet) => {
        sheet.getCell("B2").numFmt = "@"
        sheet.getCell("D9").numFmt = "0.0"
      },
      () => {},
    )
    expect(files[SHEET]?.match(/<c r="\w+" s="\d+"\/>/g)).toEqual([
      '<c r="B2" s="1"/>',
      '<c r="D9" s="2"/>',
    ])
  })
})

describe("cells formatted as text", () => {
  it("tells #N/A typed there from an error the file had", () => {
    const s = { numberFormat: "@" }
    const error = { v: { error: "#N/A" }, s }
    const cells = { 0: { 0: error, 1: { ...error, f: "=NA()" } } }
    const sheet = { name: "S", cells, columnWidths: {}, merges: [] }
    const data = toUniver({ sheets: [sheet] }, "S")
    const row = data.sheets["sheet-1"]?.cellData?.[0] ?? {}
    // As Univer has it once typed.
    row[2] = { v: "#N/A", t: 1, s: { n: { pattern: "@" } } }
    row[3] = { v: "#N/A", t: 1 }
    expect(fromUniver(data).sheets[0]?.cells[0]).toEqual({
      ...cells[0],
      2: { v: "#N/A", s },
      3: { v: { error: "#N/A" } },
    })
  })
})

describe("spreadsheet files", () => {
  it("knows .xlsx and .csv by extension, in any case", () => {
    expect(kindOf("Work/Budget.xlsx")).toBe("xlsx")
    expect(kindOf("data.CSV")).toBe("csv")
    expect(kindOf("notes.txt")).toBeUndefined()
    expect(kindOf("xlsx")).toBeUndefined()
  })

  it("opens a .csv as one sheet, and an empty file as a new workbook", async () => {
    const { vault } = fakeVault({ "a.csv": "x,y\n1,2\n", "empty.csv": "" })
    const [sheet] = (await openWorkbook(vault, "a.csv", "csv")).workbook.sheets
    expect(sheet?.cells[1]?.[1]).toEqual({ v: 2 })
    const empty = (await openWorkbook(vault, "empty.csv", "csv")).workbook
    expect(empty.sheets).toHaveLength(1)
    expect(empty.sheets[0]?.cells).toEqual({})
  })

  it("saves a .csv as text and an .xlsx as bytes, and reads its own .xlsx back", async () => {
    const { vault, written } = fakeVault({})
    const workbook = {
      sheets: [
        {
          name: "S",
          cells: { 0: { 0: { v: "a,b" }, 1: { v: 2 } } },
          columnWidths: {},
          merges: [],
        },
      ],
    }
    await saveWorkbook(vault, "a.csv", "csv", workbook)
    await saveWorkbook(vault, "a.xlsx", "xlsx", workbook)
    expect(written["a.csv"]).toBe('"a,b",2\n')
    const bytes = written["a.xlsx"]
    expect(bytes).toBeInstanceOf(Uint8Array)

    const { vault: again } = fakeVault({ "a.xlsx": bytes as Uint8Array })
    const read = (await openWorkbook(again, "a.xlsx", "xlsx")).workbook
    expect(read.sheets[0]?.cells[0]).toEqual({ 0: { v: "a,b" }, 1: { v: 2 } })
  })

  it("takes an empty .xlsx as new, because Excel cannot open a file with no bytes", async () => {
    const { vault } = fakeVault({ "new.xlsx": new Uint8Array() })
    const opened = await openWorkbook(vault, "new.xlsx", "xlsx")
    expect(opened.isNew).toBe(true)
    expect(opened.workbook.sheets).toHaveLength(1)
  })
})
