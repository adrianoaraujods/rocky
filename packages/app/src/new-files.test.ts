import { expect, it } from "vitest"

import { newFileTypes, textOf } from "./new-files.ts"
import { BUILT_IN_PLUGINS } from "./plugins.ts"

it("a new spreadsheet is a whole workbook, but not when it is a .csv file", () => {
  const spreadsheet = newFileTypes(BUILT_IN_PLUGINS, {
    enabledPlugins: ["spreadsheet"],
  }).find((type) => type.id === "spreadsheet")
  if (!spreadsheet) throw new Error("no spreadsheets to make")

  expect(textOf(spreadsheet, "Budget.xlsx")).toMatch(/^PK/)
  expect(textOf(spreadsheet, "BUDGET.XLSX")).toMatch(/^PK/)
  expect(textOf(spreadsheet, "Data.csv")).toBe("")
})
