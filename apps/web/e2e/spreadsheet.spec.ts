import type { Page } from "@playwright/test"

import {
  expandTree,
  openBrowserVault,
  readBrowserVault,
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
  await expect(frame(page).locator("canvas").first()).toBeVisible()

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
