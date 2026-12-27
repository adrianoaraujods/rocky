// Links in spreadsheets as part of the vault: listed with a note's backlinks, and
// followed through renames and moves (#123).
import { readFileSync } from "node:fs"
import type { Page } from "@playwright/test"

import { unzip } from "../../../packages/spreadsheet-frame/src/zip-fixture.ts"

import {
  expandTree,
  openBrowserVault,
  openKept,
  readBrowserVault,
  readBrowserVaultBytes,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import {
  ON,
  cellAt,
  file,
  frame,
  pressCell,
  sheetXml,
  xlsxWith,
} from "./spreadsheet.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)
test.use({ actionTimeout: 15_000 })

/** Its sheet "My sheet" links to `Notes/Ideas.md` in A1, and so do two of "Budget". */
const WORKBOOK = [
  ...readFileSync(
    new URL(
      "../../../crates/rocky-core/tests/support/workbook.xlsx",
      import.meta.url,
    ),
  ),
]

async function open(page: Page, files: Record<string, string | number[]>) {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON, ...files })
  await openBrowserVault(page)
  if (Object.keys(files).some((path) => path.includes("/")))
    await expandTree(page)
}

/** The cells that the spreadsheet says are selected. */
const selected = (page: Page) =>
  frame(page).locator("[data-u-comp=defined-name] input")

async function rename(page: Page, name: string, to: string) {
  await sidebar(page)
    .getByRole("button", { name: `Rename ${name}` })
    .click()
  const field = page.getByRole("textbox", { name: `New name for ${name}` })
  await field.fill(to)
  await field.press("Enter")
}

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Update links?" })

async function updateLinks(page: Page) {
  await dialog(page)
    .getByRole("button", { name: "Update links", exact: true })
    .click()
  await expect(dialog(page)).toBeHidden()
}

/** The addresses that the workbook at `path` links its first sheet to. */
async function targets(page: Page, path: string) {
  const bytes = await readBrowserVaultBytes(page, path)
  if (!bytes || bytes.length === 0) return []
  const rels = (await unzip(bytes))["xl/worksheets/_rels/sheet1.xml.rels"] ?? ""
  return [...rels.matchAll(/ Target="([^"]*)"/g)].map(([, target]) => target)
}

test("a note's backlinks have the cells that link to it, and open them", async ({
  page,
}) => {
  await open(page, {
    "Costs.xlsx": WORKBOOK,
    "Data.csv": "Tea;x\r\nMilk;[[Ideas|Our plans]]\r\n",
    "Notes/Ideas.md": "Some ideas",
  })
  await openKept(page, "Ideas")
  await page.getByRole("tab", { name: "Backlinks" }).click()
  const tool = page.getByRole("region", { name: "Backlinks" })
  const list = tool.getByRole("list", { name: "Links here" })
  await expect(list.getByRole("button")).toHaveText([
    "Costs.xlsx Budget B2",
    "Costs.xlsx Budget B5",
    "Costs.xlsx My sheet A1",
    "Data.csv B2",
  ])

  await list.getByRole("button", { name: "Costs.xlsx Budget B5" }).click()
  await expect(selected(page)).toHaveValue("B5")

  await page.getByRole("tab", { name: "Ideas.md", exact: true }).click()
  await list.getByRole("button", { name: "Costs.xlsx My sheet A1" }).click()
  // What that sheet names its first cell.
  await expect(selected(page)).toHaveValue("Local")

  await page.getByRole("tab", { name: "Ideas.md", exact: true }).click()
  await list.getByRole("button", { name: "Data.csv B2" }).click()
  await expect(selected(page)).toHaveValue("B2")
})

test("renaming a note updates its links in spreadsheets, and nothing else in them", async ({
  page,
}) => {
  const csv = '\ufeffTea;"x"\r\n"[[Ideas#a|b]]";1,50\r\n'
  await open(page, {
    "Costs.xlsx": WORKBOOK,
    "Data.csv": csv,
    "Home.md": "[[Ideas]]",
    "Notes/Ideas.md": "",
  })
  await rename(page, "Ideas", "Big plans")
  // The same preview has the links in notes and in spreadsheets.
  await expect(dialog(page).getByRole("listitem")).toHaveCount(5)
  for (const link of [
    "Home: Ideas → Big plans",
    "Data.csv: Ideas#a → Big plans#a",
    "Costs.xlsx: ./Notes/Ideas.md → ./Notes/Big plans.md",
  ])
    await expect(dialog(page).getByText(link).first()).toBeVisible()
  await updateLinks(page)
  await expect(file(page, "Big plans")).toBeVisible()

  await expect
    .poll(() => readBrowserVault(page, "Home.md"))
    .toBe("[[Big plans]]")
  await expect
    .poll(() => readBrowserVault(page, "Data.csv"))
    .toBe(csv.replace("Ideas", "Big plans"))
  await expect
    .poll(() => targets(page, "Costs.xlsx"))
    .toContain("Notes/Big%20plans.md")
  const renamed = await readBrowserVaultBytes(page, "Costs.xlsx")
  const before = await unzip(Uint8Array.from(WORKBOOK))
  const after = await unzip(renamed ?? new Uint8Array())
  expect(Object.keys(after)).toEqual(Object.keys(before))
  expect(
    Object.keys(after).filter((name) => after[name] !== before[name]),
  ).toEqual([
    "xl/worksheets/_rels/sheet1.xml.rels",
    "xl/worksheets/_rels/sheet2.xml.rels",
  ])
})

test("an open workbook is saved before its links are updated, and stays where it was", async ({
  page,
}) => {
  const rows = Array.from(
    { length: 200 },
    (_, row) =>
      `<row r="${row + 1}"><c r="A${row + 1}"><v>${row + 1}</v></c></row>`,
  ).join("")
  await open(page, {
    "Costs.xlsx": xlsxWith(
      `<sheetData>${rows}</sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>`,
      false,
      "",
      ["Ideas.md"],
    ),
    "Ideas.md": "",
    "Other.md": "",
  })
  await openKept(page, "Costs.xlsx")
  await cellAt(page, 0, 0)
  // Down the sheet, by way of the box that names the selected cells.
  await selected(page).fill("C150")
  await selected(page).press("Enter")
  await expect(selected(page)).toHaveValue("C150")
  const at = await cellAt(page, 5, 3)
  await page.mouse.move(at.x, at.y)
  await page.mouse.wheel(0, 240)
  await pressCell(page, 5, 3)
  await expect(selected(page)).toHaveValue(/^D1\d\d$/)
  const cell = await selected(page).inputValue()
  const next = `D${Number(cell.slice(1)) + 1}`
  await page.keyboard.type("typed")
  // With the text still in the cell's editor.
  await rename(page, "Ideas", "Plans")
  await updateLinks(page)

  await expect.poll(() => targets(page, "Costs.xlsx")).toEqual(["Plans.md"])
  expect(await sheetXml(page, "Costs.xlsx")).toContain(`<c r="${cell}"`)
  // The page is opened anew, with the new link, at the same place.
  await expect(selected(page)).toHaveValue(cell)
  await pressCell(page, 6, 3)
  await expect(selected(page)).toHaveValue(next)

  // It has the file as it is now: an edit of it keeps the new link.
  await page.keyboard.type("more")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => sheetXml(page, "Costs.xlsx"))
    .toContain(`<c r="${next}"`)
  expect(await targets(page, "Costs.xlsx")).toEqual(["Plans.md"])
})

test("moving a workbook that is open updates its links", async ({ page }) => {
  await open(page, {
    "Costs.xlsx": xlsxWith(
      '<sheetData/><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>',
      false,
      "",
      ["Ideas.md"],
    ),
    "Ideas.md": "",
    "Money/Pay.md": "",
  })
  await openKept(page, "Costs.xlsx")
  await pressCell(page, 1, 1)
  await page.keyboard.type("Tea")
  await file(page, "Costs.xlsx").dragTo(file(page, "Money"))
  await expect(
    dialog(page).getByText("Costs.xlsx: ./Ideas.md → ../Ideas.md"),
  ).toBeVisible()
  await updateLinks(page)

  await expect
    .poll(() => targets(page, "Money/Costs.xlsx"))
    .toEqual(["../Ideas.md"])
  expect(await sheetXml(page, "Money/Costs.xlsx")).toContain('<c r="B2"')
  // The tab goes on with the moved file.
  await pressCell(page, 2, 1)
  await page.keyboard.type("Milk")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => sheetXml(page, "Money/Costs.xlsx"))
    .toContain('<c r="B3"')
  expect(await targets(page, "Money/Costs.xlsx")).toEqual(["../Ideas.md"])
  expect(await readBrowserVaultBytes(page, "Costs.xlsx")).toBeNull()
})

test("a workbook that cannot be read is left alone, and the rename says so", async ({
  page,
}) => {
  // As Excel saves one with a password.
  const locked = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3]
  await open(page, {
    "Ideas.md": "",
    "Home.md": "[[Ideas]]",
    "Pay.xlsx": locked,
  })
  await rename(page, "Ideas", "Plans")
  await updateLinks(page)
  await expect(sidebar(page).getByRole("alert")).toContainText(
    "Pay.xlsx is protected by a password",
  )
  await expect.poll(() => readBrowserVault(page, "Home.md")).toBe("[[Plans]]")
  expect([...((await readBrowserVaultBytes(page, "Pay.xlsx")) ?? [])]).toEqual(
    locked,
  )
})
