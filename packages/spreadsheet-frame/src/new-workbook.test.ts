import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { newWorkbookText } from "./new-workbook.ts"
import { emptyWorkbook } from "./workbook.ts"
import { readXlsx } from "./xlsx.ts"

const manifest = JSON.parse(
  readFileSync(
    new URL(
      "../../app/src/plugins/spreadsheet/rocky-plugin.json",
      import.meta.url,
    ),
    "utf8",
  ),
)
const { text } = manifest.contributes.documentTypes[0].create

describe("the new .xlsx file in the plugin's manifest", () => {
  it("is what newWorkbookText makes", () => {
    expect(text).toBe(newWorkbookText())
  })

  it("is a workbook with one empty sheet, and the same bytes as text", async () => {
    const bytes = new TextEncoder().encode(text)
    expect(bytes).toHaveLength(text.length)
    const { sheets } = await readXlsx(bytes)
    expect(sheets).toHaveLength(1)
    expect(sheets).toMatchObject(emptyWorkbook().sheets)
  })
})
