import { describe, expect, it } from "vitest"

import { type Vault, kindOf, openWorkbook, saveWorkbook } from "./file.ts"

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
