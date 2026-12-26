import type { Page } from "@playwright/test"

import {
  unzip,
  zip,
} from "../../../packages/spreadsheet-frame/src/zip-fixture.ts"

import {
  expandTree,
  newFile,
  openBrowserVault,
  readBrowserVault,
  readBrowserVaultBytes,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// Opening the vault loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const ON = JSON.stringify({ enabledPlugins: ["image", "code", "spreadsheet"] })

/** A frame's page refused something its Content-Security-Policy does not allow. */
function policyViolations(page: Page): string[] {
  const violations: string[] = []
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) {
      violations.push(message.text())
    }
  })
  return violations
}

const frame = (page: Page) =>
  page.frameLocator('iframe[title="Spreadsheet (Univer)"]')

/** Presses in the middle of a cell, by zero-based row and column. */
async function pressCell(page: Page, row: number, column: number) {
  const at = await cellAt(page, row, column)
  await page.mouse.click(at.x, at.y)
}

/** Where a cell of a new sheet is: its headers and cells have fixed sizes. */
async function cellAt(page: Page, row: number, column: number) {
  const canvas = frame(page).locator("[id^=univer-sheet-main-canvas]")
  await canvas.waitFor()
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the sheet has no canvas")
  const [x, y] = [box.x + 46 + column * 88, box.y + 20 + row * 24]
  return { x: x + 44, y: y + 12, right: x + 88, bottom: y + 24 }
}

/** Runs in a spreadsheet's page: makes its saves fail. */
function failWrites() {
  const { rocky } = window as unknown as { rocky: { vault: object } }
  Object.assign(rocky.vault, {
    write: () => Promise.reject(new Error("disk full")),
  })
}

/** Runs in a spreadsheet's page: makes its saves wait for `letWritesGo`. */
function holdWrites() {
  const page = window as unknown as {
    letGo: () => void
    rocky: { vault: { write: (path: string, text: string) => Promise<void> } }
  }
  const { vault } = page.rocky
  const { write } = vault
  const released = new Promise<void>((resolve) => {
    page.letGo = resolve
  })
  Object.assign(vault, {
    write: (path: string, text: string) =>
      released.then(() => write(path, text)),
  })
}

function letWritesGo() {
  ;(window as unknown as { letGo: () => void }).letGo()
}

const file = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true })

/** The first sheet of an .xlsx file (a zip archive), as the XML in it. */
async function sheetXml(page: Page, path: string) {
  const bytes = await readBrowserVaultBytes(page, path)
  if (!bytes || bytes.length === 0) return ""
  const xml = (await unzip(bytes))[SHEET]
  if (xml === undefined) throw new Error("the workbook has no first sheet")
  return xml
}

const SHEET = "xl/worksheets/sheet1.xml"

/** An .xlsx file with one sheet, whose elements are `content`, and `names`. */
function xlsxWith(content: string, date1904 = false, names = ""): number[] {
  const types = "application/vnd.openxmlformats-officedocument.spreadsheetml"
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  const rels =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  const relations = (list: [type: string, target: string][]) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list
      .map(
        ([type, target], index) =>
          `<Relationship Id="rId${index + 1}" Type="${rels}/${type}" Target="${target}"/>`,
      )
      .join("")}</Relationships>`
  return [
    ...zip({
      "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/><Override PartName="/${SHEET}" ContentType="${types}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/></Types>`,
      "_rels/.rels": relations([["officeDocument", "xl/workbook.xml"]]),
      "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${rels}"><workbookPr${date1904 ? ' date1904="1"' : ""}/><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets>${names && `<definedNames>${names}</definedNames>`}</workbook>`,
      "xl/_rels/workbook.xml.rels": relations([
        ["worksheet", "worksheets/sheet1.xml"],
        ["styles", "styles.xml"],
      ]),
      // Cells of style 1 are dates, 2 durations and 3 text.
      "xl/styles.xml": `<styleSheet xmlns="${main}"><fonts count="1"><font/></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="46" applyNumberFormat="1"/><xf numFmtId="49" applyNumberFormat="1"/></cellXfs></styleSheet>`,
      [SHEET]: `<worksheet xmlns="${main}" xmlns:r="${rels}">${content}</worksheet>`,
    }),
  ]
}

/** The formulas in the first sheet of an .xlsx file, by cell. */
async function formulasIn(page: Page, path: string) {
  const xml = await sheetXml(page, path)
  return Object.fromEntries(
    [...xml.matchAll(/<c r="(\w+)"[^>]*><f>([^<]*)<\/f>/g)].map(
      ([, cell, formula]) => [cell, formula],
    ),
  )
}

/** Types `text` into the cell under the sheet's top-left area, and commits it. */
async function typeIntoACell(page: Page, text: string) {
  const canvas = frame(page).locator("canvas").first()
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the sheet has no canvas")
  // Past the row and column headers, inside the first cells.
  await page.mouse.click(box.x + 120, box.y + 70)
  await page.keyboard.type(text)
  await page.keyboard.press("Enter")
}

test("a workbook that is only read stays in a temporary tab, also as its formulas are worked out", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Sums.xlsx": xlsxWith(
      `<sheetData><row r="1"><c r="A1"><v>2</v></c><c r="B1"><f>A1*3</f></c><c r="C1"><f>SUM(A1:B1)</f><v>8</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>${"many words ".repeat(20)}</t></is></c></row></sheetData>`,
    ),
  })
  await openBrowserVault(page)
  await file(page, "Sums.xlsx").click()
  await expect(frame(page).locator("canvas").first()).toBeVisible()
  // Longer than the formulas take, and the wait for a pause in the edits.
  await page.waitForTimeout(4000)
  const tab = page.getByRole("tab", { name: "Sums.xlsx" })
  await expect(tab).toHaveAccessibleDescription(/Temporary tab/)
  await typeIntoACell(page, "777")
  await expect(tab).not.toHaveAccessibleDescription(/Temporary tab/)
})

test("a .csv file opens in the spreadsheet frame, warns about its limits, and edits are saved to the file", async ({
  page,
}) => {
  const violations = policyViolations(page)
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "name,qty\nTea,3\n",
  })
  await openBrowserVault(page)

  await sidebar(page)
    .getByRole("button", { name: "Data.csv", exact: true })
    .click()
  const iframe = page.locator('iframe[title="Spreadsheet (Univer)"]')
  await expect(iframe).toBeVisible()
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts")
  await expect(frame(page).getByRole("status")).toContainText(
    /formatting is lost/,
  )

  await typeIntoACell(page, "777")

  await expect
    .poll(async () => (await readBrowserVault(page, "Data.csv")) ?? "")
    .toContain("777")
  // What was there stays.
  expect(await readBrowserVault(page, "Data.csv")).toContain("Tea")
  expect(violations).toEqual([])
})

test("an .xlsx file opens with a warning that features may be lost and is saved as a workbook", async ({
  page,
}) => {
  const violations = policyViolations(page)
  await page.goto("/")
  // An empty file: a new workbook, which the page writes as a valid .xlsx.
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Budget.xlsx": "",
  })
  await openBrowserVault(page)

  await sidebar(page)
    .getByRole("button", { name: "Budget.xlsx", exact: true })
    .click()
  const status = frame(page).getByRole("status")
  await expect(status).toBeVisible()
  await expect(status).toContainText(/lost/)

  // A zip archive: "PK" first.
  await expect
    .poll(async () => (await readBrowserVault(page, "Budget.xlsx")) ?? "")
    .toMatch(/^PK/)

  await frame(page).getByRole("button", { name: "Dismiss" }).click()
  await expect(status).toHaveCount(0)

  await typeIntoACell(page, "hello")
  // Saved again after the edit (the zip's size changes with the cell).
  const before = (await readBrowserVault(page, "Budget.xlsx"))?.length
  await expect
    .poll(async () => (await readBrowserVault(page, "Budget.xlsx"))?.length)
    .not.toBe(before)
  expect(violations).toEqual([])
})

test("an edit changes nothing else in a .csv file", async ({ page }) => {
  const rest =
    '\uFEFF"id";price;note\r\n12345678901234567890;1.50;"Tea"\r\n007;1e5;1,50'
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": rest,
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()

  await pressCell(page, 0, 1)
  await page.keyboard.type("cost")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Data.csv"))
    .toBe(rest.replace("price", "cost"))

  // A cleared cell leaves its field.
  await pressCell(page, 0, 2)
  await page.keyboard.press("Delete")
  await expect
    .poll(() => readBrowserVault(page, "Data.csv"))
    .toBe(rest.replace("price;note", "cost;"))
})

test("TRUE and FALSE stay booleans in a .csv file, typed, read or worked out", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "true,x\nFALSE,\n,\n,\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()

  await pressCell(page, 0, 1)
  for (const text of ["TRUE", "false", "=A1=TRUE", "=NOT(B1)"]) {
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
  }
  await expect
    .poll(() => readBrowserVault(page, "Data.csv"))
    .toBe("true,TRUE\nFALSE,FALSE\n,TRUE\n,FALSE\n")
})

test("dates, times, percentages and amounts are saved in a .csv file as they show", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "2024-01-31,\n2024-1-5,\n12.5%,\n01/02/2024,\n,\n,\n,\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()

  await pressCell(page, 0, 1)
  for (const text of [
    "2025-03-09",
    "10:30",
    "12.345%",
    "$5.50",
    "=EDATE(A1,1)",
    "=B3",
    "2/3/2025",
  ]) {
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
  }
  const saved =
    "2024-01-31,2025-03-09\n2024-1-5,10:30\n12.5%,12.345%\n01/02/2024,$5.50\n,2024/02/29\n,12.345%\n,2/3/2025\n"
  await expect.poll(() => readBrowserVault(page, "Data.csv")).toBe(saved)

  // Opened again, the dates are still dates, and typing another keeps them so.
  await page.getByRole("button", { name: "Close Data.csv" }).click()
  await file(page, "Data.csv").click()
  await pressCell(page, 0, 0)
  await page.keyboard.type("2024-02-29")
  await page.keyboard.press("Enter")
  await pressCell(page, 5, 0)
  await page.keyboard.type("=MAX(A2:B1)")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => readBrowserVault(page, "Data.csv"))
    .toBe(
      saved
        .replace("2024-01-31", "2024-02-29")
        .replace("\n,12.3", "\n2025-03-09,12.3"),
    )
})

test("booleans and errors typed in a new spreadsheet, which has a font of its own, are what they are", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON })
  await openBrowserVault(page)
  await newFile(page, "Spreadsheet")
  await page.keyboard.press("Enter")

  await pressCell(page, 0, 0)
  for (const text of ["TRUE", "false", "=A1=TRUE", "#N/A", "Name", "12"]) {
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
  }
  const cells = async () =>
    [
      ...(await sheetXml(page, "Untitled.xlsx")).matchAll(
        /<c r="(\w+)"(?: s="\d+")?(?: t="(\w+)")?>(.*?)<\/c>/g,
      ),
    ].map(([, cell, type, content]) =>
      // Text is kept elsewhere, by its number.
      type === "s" ? [cell, type] : [cell, type, content],
    )
  await expect.poll(cells).toEqual([
    ["A1", "b", "<v>1</v>"],
    ["A2", "b", "<v>0</v>"],
    ["A3", "b", "<f>A1=TRUE</f><v>1</v>"],
    ["A4", "e", "<v>#N/A</v>"],
    ["A5", "s"],
    ["A6", undefined, "<v>12</v>"],
  ])
})

test("booleans and errors are saved in an .xlsx file as what they are", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Budget.xlsx": "",
  })
  await openBrowserVault(page)
  await file(page, "Budget.xlsx").click()

  await pressCell(page, 0, 0)
  for (const text of ["TRUE", "false", "=A1=A2", "=NA()", "#N/A", "'#N/A"]) {
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
  }
  const cells = async () =>
    [
      ...(await sheetXml(page, "Budget.xlsx")).matchAll(
        /<c r="(\w+)"[^>]*? t="(\w+)">(.*?)<\/c>/g,
      ),
    ].map(([, cell, type, content]) =>
      // Text is kept elsewhere, by its number.
      type === "s" ? [cell, type] : [cell, type, content],
    )
  await expect.poll(cells).toEqual([
    ["A1", "b", "<v>1</v>"],
    ["A2", "b", "<v>0</v>"],
    ["A3", "b", "<f>A1=A2</f><v>0</v>"],
    ["A4", "e", "<f>NA()</f><v>#N/A</v>"],
    ["A5", "e", "<v>#N/A</v>"],
    ["A6", "s"],
  ])
})

test("an edit keeps the array formulas, links and dates of an .xlsx file, and new results fill their range", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Budget.xlsx": xlsxWith(
      `<sheetData>
        <row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="array" ref="B1:B3">A1:A3*2</f><v>2</v></c><c r="C1"><f t="array" ref="C1">SUM(A1:A3*A1:A3)</f><v>14</v></c></row>
        <row r="2"><c r="A2"><v>2</v></c><c r="B2"><v>4</v></c><c r="C2" s="1"><v>43860</v></c></row>
        <row r="3"><c r="A3"><v>3</v></c><c r="B3"><v>6</v></c><c r="C3" s="2"><v>1.5</v></c></row>
      </sheetData><hyperlinks><hyperlink ref="A3" location="S!A1" tooltip="Up"/></hyperlinks>`,
      true,
    ),
  })
  await openBrowserVault(page)
  await file(page, "Budget.xlsx").click()

  const cells = async () =>
    Object.fromEntries(
      [
        ...(await sheetXml(page, "Budget.xlsx")).matchAll(
          /<c r="([A-C]\d)"[^>]*>(.*?)<\/c>/g,
        ),
      ].map(([, cell, content]) => [cell, content]),
    )
  const rest = { C2: "<v>43860</v>", C3: "<v>1.5</v>" }
  const formulas = {
    B1: '<f t="array" ref="B1:B3">A1:A3*2</f>',
    C1: '<f t="array" ref="C1">SUM(A1:A3*A1:A3)</f>',
  }
  await pressCell(page, 0, 4)
  await page.keyboard.type("new")
  await page.keyboard.press("Enter")
  await expect.poll(() => sheetXml(page, "Budget.xlsx")).toContain('r="E1"')
  expect(await cells()).toEqual({
    ...rest,
    A1: "<v>1</v>",
    A2: "<v>2</v>",
    A3: "<v>3</v>",
    B1: `${formulas.B1}<v>2</v>`,
    B2: "<v>4</v>",
    B3: "<v>6</v>",
    C1: `${formulas.C1}<v>14</v>`,
  })

  await pressCell(page, 1, 0)
  await page.keyboard.type("10")
  await page.keyboard.press("Enter")
  await expect.poll(cells).toEqual({
    ...rest,
    A1: "<v>1</v>",
    A2: "<v>10</v>",
    A3: "<v>3</v>",
    B1: `${formulas.B1}<v>2</v>`,
    B2: "<v>20</v>",
    B3: "<v>6</v>",
    C1: `${formulas.C1}<v>110</v>`,
  })
  expect(await sheetXml(page, "Budget.xlsx")).toContain(
    '<hyperlink ref="A3" location="S!A1" tooltip="Up"/>',
  )

  // Written anew, it is as large as its new results.
  await pressCell(page, 0, 1)
  await page.keyboard.type("=A1:A2*3")
  await page.keyboard.press("Enter")
  await expect.poll(cells).toEqual({
    ...rest,
    A1: "<v>1</v>",
    A2: "<v>10</v>",
    A3: "<v>3</v>",
    B1: '<f t="array" ref="B1:B2">A1:A2*3</f><v>3</v>',
    B2: "<v>30</v>",
    C1: `${formulas.C1}<v>110</v>`,
  })
})

/** A conditional format on `cells`. */
const rule = (cells: string) =>
  `<conditionalFormatting sqref="${cells}"><cfRule type="cellIs" priority="1" operator="greaterThan"><formula>2</formula></cfRule></conditionalFormatting>`

test("an .xlsx file keeps its names, hidden rows and columns, and rules where their cells are", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Budget.xlsx": xlsxWith(
      `<cols><col min="2" max="2" width="9" hidden="1" customWidth="1"/></cols><sheetData>
        <row r="1"><c r="A1"><v>1</v></c><c r="C1"><f>SUM(Total)</f><v>10</v></c></row>
        <row r="2" hidden="1"><c r="A2"><v>2</v></c><c r="B2"><v>99</v></c></row>
        <row r="3"><c r="A3"><v>3</v></c></row>
        <row r="4"><c r="A4"><v>4</v></c></row>
      </sheetData>${rule("A1:A4")}`,
      false,
      `<definedName name="Total">S!$A$1:$A$4</definedName>`,
    ),
  })
  await openBrowserVault(page)
  await file(page, "Budget.xlsx").click()
  const sheet = () => sheetXml(page, "Budget.xlsx")

  // The second row that shows is the third.
  await pressCell(page, 1, 0)
  await page.keyboard.type("30")
  await page.keyboard.press("Enter")
  await expect
    .poll(sheet)
    .toMatch(/<c r="C1"[^>]*><f>SUM\(Total\)<\/f><v>37<\/v>/)
  const saved = await sheet()
  expect(saved).toMatch(/<c r="A3"[^>]*><v>30<\/v>/)
  expect(saved).toMatch(/<row r="2"[^>]* hidden="1"/)
  expect(saved).toMatch(/<col min="2" max="2"[^>]* hidden="1"/)
  expect(saved).toContain(rule("A1:A4"))

  // A4 dragged to the third column that shows, by its border.
  await pressCell(page, 2, 0)
  const from = await cellAt(page, 2, 0)
  const to = await cellAt(page, 4, 2)
  await page.mouse.move(from.x, from.bottom)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
  await expect.poll(sheet).toContain(rule("A1:A3"))
  await page.keyboard.press("ControlOrMeta+z")
  await expect.poll(sheet).toContain(rule("A1:A4"))

  // An array formula typed here is one in the file.
  await pressCell(page, 5, 2)
  await page.keyboard.type("=A3:A4*2")
  await page.keyboard.press("Enter")
  await expect.poll(sheet).toContain('<f t="array" ref="D7:D8">A3:A4*2</f>')
})

test("#N/A typed in a cell formatted as text is saved as text", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Budget.xlsx": xlsxWith(
      `<sheetData><row r="1"><c r="A1" s="3"/><c r="B1" s="3" t="e"><v>#N/A</v></c></row><row r="2"><c r="A2" s="3"/></row></sheetData>`,
    ),
  })
  await openBrowserVault(page)
  await file(page, "Budget.xlsx").click()

  await pressCell(page, 0, 0)
  for (const text of ["#N/A", "007"]) {
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
  }
  await expect
    .poll(async () =>
      Object.fromEntries(
        [
          ...(await sheetXml(page, "Budget.xlsx")).matchAll(
            /<c r="(\w+)"[^>]*? t="(\w+)">/g,
          ),
        ].map(([, cell, type]) => [cell, type]),
      ),
    )
    .toEqual({ A1: "s", A2: "s", B1: "e" })
})

test("closing or leaving a spreadsheet right after an edit keeps the edit", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "a,b\n1,2\n",
    "Other.csv": "x\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()

  await pressCell(page, 0, 0)
  await page.keyboard.type("closed")
  await page.keyboard.press("Enter")
  // Well inside the frame's delays: the host has the frame save first.
  await page.getByRole("button", { name: "Close Data.csv" }).click()
  await expect(page.getByRole("tab", { name: "Data.csv" })).toHaveCount(0)
  expect(await readBrowserVault(page, "Data.csv")).toBe("closed,b\n1,2\n")

  // The cell is still being typed in.
  await file(page, "Data.csv").click()
  await pressCell(page, 1, 1)
  await page.keyboard.type("left")
  await file(page, "Other.csv").click()
  await expect(
    page.getByRole("tab", { name: "Other.csv", selected: true }),
  ).toBeVisible()
  await expect
    .poll(() => readBrowserVault(page, "Data.csv"))
    .toBe("closed,b\n1,left\n")

  // A .csv file holds results, which Univer works out a moment later.
  await pressCell(page, 0, 0)
  await page.keyboard.type("=6*7")
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Close Other.csv" }).click()
  await expect(page.getByRole("tab", { name: "Other.csv" })).toHaveCount(0)
  expect(await readBrowserVault(page, "Other.csv")).toBe("42\n")
})

test("a spreadsheet opened anew, because its file changed, still saves as it closes", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "a;1.50\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()
  await cellAt(page, 0, 0)
  const opened = await page.locator("iframe").elementHandle()
  await seedBrowserVault(page, { "Data.csv": "b;2.50\nc;3.50\n" })
  // The watcher takes a few seconds to look at the vault again.
  await expect
    .poll(() => opened?.evaluate((element) => element.isConnected), {
      timeout: 30_000,
    })
    .toBe(false)

  await pressCell(page, 0, 0)
  await page.keyboard.type("last")
  await page.getByRole("button", { name: "Close Data.csv" }).click()
  await expect(page.getByRole("tab", { name: "Data.csv" })).toHaveCount(0)
  expect(await readBrowserVault(page, "Data.csv")).toBe("last;2.50\nc;3.50\n")
})

test("a spreadsheet that cannot be saved stays open and says so", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "a,b\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()
  await pressCell(page, 0, 0)
  await frame(page).locator("body").evaluate(failWrites)
  await page.keyboard.type("kept")
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Close Data.csv" }).click()

  const strip = page.getByRole("alert")
  await expect(strip).toContainText("Could not save: disk full")
  const told = page.getByText(/Data.csv could not be saved: disk full/)
  await expect(told).toBeVisible()
  await expect(page.getByRole("tab", { name: "Data.csv" })).toBeVisible()

  await page.getByRole("button", { name: "Discard" }).click()
  await expect(told).toHaveCount(0)
  await cellAt(page, 0, 0)
  await expect(strip).toHaveCount(0)
  await page.getByRole("button", { name: "Close Data.csv" }).click()
  await expect(page.getByRole("tab", { name: "Data.csv" })).toHaveCount(0)
  expect(await readBrowserVault(page, "Data.csv")).toBe("a,b\n")
})

test("the browser asks before it leaves a cell being typed in", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "a,b\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()
  await pressCell(page, 0, 0)
  await page.keyboard.type("typed")
  // The sheet has drawn the text, and what it told the app has arrived.
  await frame(page)
    .locator("body")
    .evaluate(() => new Promise((done) => requestAnimationFrame(done)))
  await page.evaluate(() => new Promise((done) => setTimeout(done)))
  const asked = page.waitForEvent("dialog")
  await page.close({ runBeforeUnload: true })
  const dialog = await asked
  expect(dialog.type()).toBe("beforeunload")
  await dialog.dismiss()
  await expect.poll(() => readBrowserVault(page, "Data.csv")).toBe("typed,b\n")
})

test("a spreadsheet that takes long to save stays open until it has", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "a,b\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()
  await pressCell(page, 0, 0)
  await frame(page).locator("body").evaluate(holdWrites)
  await page.keyboard.type("kept")
  await page.keyboard.press("Enter")
  const close = page.getByRole("button", { name: "Close Data.csv" })
  const saving = page.getByText("Data.csv is still being saved.")
  await close.click()
  await expect(saving).toBeVisible()
  expect(await readBrowserVault(page, "Data.csv")).toBe("a,b\n")

  // What is typed while the save goes on is saved too, before the tab goes.
  await pressCell(page, 0, 1)
  await page.keyboard.type("too")
  await close.click()
  await frame(page).locator("body").evaluate(letWritesGo)
  await expect(saving).toHaveCount(0)
  await expect(page.getByRole("tab", { name: "Data.csv" })).toHaveCount(0)
  expect(await readBrowserVault(page, "Data.csv")).toBe("kept,too\n")
})

test("a spreadsheet whose save hangs can be closed once its edits are discarded", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "a,b\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()
  await pressCell(page, 0, 0)
  await frame(page).locator("body").evaluate(holdWrites)
  await page.keyboard.type("lost")
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Close Data.csv" }).click()
  await page.getByRole("button", { name: "Discard" }).click()

  // The sheet is back as the file has it, and saves again.
  await pressCell(page, 0, 1)
  await page.keyboard.type("new")
  await page.getByRole("button", { name: "Close Data.csv" }).click()
  await expect(page.getByRole("tab", { name: "Data.csv" })).toHaveCount(0)
  expect(await readBrowserVault(page, "Data.csv")).toBe("a,new\n")
})

test("a formula filled down is kept as a formula, also once its first cell is edited", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Budget.xlsx": "",
  })
  await openBrowserVault(page)
  await file(page, "Budget.xlsx").click()

  await pressCell(page, 0, 0)
  for (const text of ["1", "2", "3", "4"]) {
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
  }
  await pressCell(page, 0, 1)
  await page.keyboard.type("=A1*2+$A$1")
  await page.keyboard.press("Enter")
  await pressCell(page, 0, 1)
  // The handle in the cell's corner.
  const from = await cellAt(page, 0, 1)
  const to = await cellAt(page, 3, 1)
  // It can be dragged once the pointer shows so, a moment after the press.
  await expect
    .poll(async () => {
      await page.mouse.move(from.x, from.y)
      await page.mouse.move(from.right, from.bottom)
      return frame(page)
        .locator("[id^=univer-sheet-main-canvas]")
        .evaluate((canvas) => getComputedStyle(canvas).cursor)
    })
    .toBe("crosshair")
  await page.mouse.down()
  await page.mouse.move(to.x, to.y - 10, { steps: 5 })
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await page.mouse.up()

  await expect
    .poll(() => formulasIn(page, "Budget.xlsx"))
    .toEqual({
      B1: "A1*2+$A$1",
      B2: "A2*2+$A$1",
      B3: "A3*2+$A$1",
      B4: "A4*2+$A$1",
    })

  // The cell that holds the text for all of them is edited, and then the next
  // one, which took that over, is cleared.
  await pressCell(page, 0, 1)
  await page.keyboard.type("9")
  await page.keyboard.press("Enter")
  await expect
    .poll(() => formulasIn(page, "Budget.xlsx"))
    .toEqual({ B2: "A2*2+$A$1", B3: "A3*2+$A$1", B4: "A4*2+$A$1" })
  await pressCell(page, 1, 1)
  await page.keyboard.press("Delete")
  await expect
    .poll(() => formulasIn(page, "Budget.xlsx"))
    .toEqual({ B3: "A3*2+$A$1", B4: "A4*2+$A$1" })
})

test("a spreadsheet that opens leaves the focus where the user is typing", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Data.csv": "a,b\n1,2\n",
  })
  await openBrowserVault(page)
  await file(page, "Data.csv").click()
  await page.keyboard.press("Control+p")
  const filter = page.getByLabel("Filter commands")
  await expect(filter).toBeFocused()

  // Univer's cell editor, which it focuses once it has started.
  const editor = frame(page).locator("[contenteditable=true]").first()
  await editor.waitFor({ state: "attached" })
  await page.keyboard.type("spread")
  await expect(filter).toBeFocused()
  await expect(filter).toHaveValue("spread")
  await page.keyboard.press("Escape")

  // Once the user goes to the sheet, it has the focus.
  await typeIntoACell(page, "777")
  await expect.poll(() => readBrowserVault(page, "Data.csv")).toContain("777")
})

test("the New spreadsheet command makes a workbook in the folder of the open file", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    ".rocky/settings.json": ON,
    "Work/Data.csv": "a,b\n1,2\n",
  })
  await openBrowserVault(page)
  await expandTree(page)
  await sidebar(page)
    .getByRole("button", { name: "Data.csv", exact: true })
    .click()

  // The sheet need not have started. That it leaves the focus alone when it
  // does is the test above.
  await page.getByRole("tab", { name: "Data.csv", exact: true }).focus()
  await page.keyboard.press("Control+p")
  await page.getByRole("button", { name: /New spreadsheet/ }).click()
  // Left empty, the field takes the free name it suggests.
  await sidebar(page)
    .getByRole("textbox", { name: "Spreadsheet name" })
    .press("Enter")

  await expect(page.getByRole("tab", { name: "Untitled.xlsx" })).toBeVisible()
  await expect
    .poll(
      async () => (await readBrowserVault(page, "Work/Untitled.xlsx")) ?? "",
    )
    .toMatch(/^PK/)
})

test("a new spreadsheet is a whole workbook even when the sheet cannot start", async ({
  page,
}) => {
  await page.route(/\/assets\/frame-[^/]*\.js$/, (route) => route.abort())
  await page.goto("/")
  await seedBrowserVault(page, { ".rocky/settings.json": ON })
  await openBrowserVault(page)
  await newFile(page, "Spreadsheet")
  await page.keyboard.press("Enter")

  await expect(page.getByRole("alert")).toContainText(/could not be shown/)
  // A zip archive whose parts are not compressed.
  const text = await readBrowserVault(page, "Untitled.xlsx")
  expect(text).toMatch(/^PK/)
  expect(text).toContain("<sheetData/>")
})

test("the plugin is off until the vault turns it on", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, { "Data.csv": "a,b\n", "Idea.typ": "= Idea" })
  await openBrowserVault(page)

  await expect(
    sidebar(page).getByRole("button", { name: "Data.csv", exact: true }),
  ).toHaveCount(0)
  await page.keyboard.press("Control+p")
  await expect(page.getByRole("button", { name: /Quick open/ })).toBeVisible()
  await expect(
    page.getByRole("button", { name: /New spreadsheet/ }),
  ).toHaveCount(0)
})
