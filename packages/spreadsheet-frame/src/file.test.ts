import ExcelJS from "exceljs"
import { describe, expect, it } from "vitest"

import { type Vault, kindOf, openWorkbook, saveWorkbook } from "./file.ts"
import { fromUniver, toUniver } from "./univer-data.ts"
import type { Sheet } from "./workbook.ts"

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

  it("keeps an empty text that has a link as empty text", async () => {
    const sheet = await resaveXlsx((source) => {
      source.getCell("A1").value = {
        text: "x",
        hyperlink: "https://example.com",
      }
      Object.assign(source.getCell("A1").model, { text: "" })
    })
    expect(sheet.getCell("A1").value ?? "").toBe("")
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
