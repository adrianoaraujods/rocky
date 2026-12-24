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
