import { readFileSync } from "node:fs"

import type { Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

async function openPlan(page: Page, text: string) {
  await seedBrowserVault(page, { "Plan.typ": text })
  await openBrowserVault(page)
  await sidebar(page).getByRole("treeitem", { name: "Plan" }).click()
  await expect(page.locator(".cm-content").first()).toBeVisible()
}

async function exportPlan(page: Page) {
  await page
    .getByRole("tab", { name: "Plan", exact: true })
    .click({ button: "right" })
  await page.getByRole("menuitem", { name: "Export to PDF…" }).click()
}

/** The PDF, but for what tells two exports apart: its ids. */
async function exported(page: Page): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    exportPlan(page),
  ])
  expect(download.suggestedFilename()).toBe("Plan.pdf")
  const pdf = readFileSync(await download.path(), "latin1")
  expect(pdf).toMatch(/^%PDF-/)
  return pdf
}

test("a note is downloaded as the same PDF in a dark theme", async ({
  page,
}) => {
  await page.goto("/")
  await openPlan(page, "= Plan\n\nSome `code` and $x^2$.\n")
  const light = await exported(page)
  await page.keyboard.press("Control+p")
  await page.getByRole("button", { name: /^Switch to dark theme/ }).click()
  await expect(page.locator("html")).toHaveClass(/dark/)
  expect(await exported(page)).toBe(light)
})

test("a note with an error downloads nothing and shows it", async ({
  page,
}) => {
  await page.goto("/")
  await openPlan(page, "= Plan\n\n#nope\n")
  let downloads = 0
  page.on("download", () => downloads++)
  await exportPlan(page)
  await expect(
    page.getByText(
      "Plan could not be exported to PDF: unknown variable: nope (line 3)",
    ),
  ).toBeVisible({ timeout: 60_000 })
  expect(downloads).toBe(0)
})

test("the window stays in use during a long export", async ({ page }) => {
  await page.goto("/")
  await openPlan(
    page,
    "#set page(height: 200pt)\n#for i in range(20000) [Line #i. ]\n",
  )
  // The preview takes its own time with it.
  await sidebar(page).getByRole("treeitem", { name: "Plan" }).waitFor()
  const download = page.waitForEvent("download", { timeout: 100_000 })
  let done = false
  void download.then(() => (done = true))
  await exportPlan(page)
  await expect(page.getByText("Exporting Plan to PDF…")).toBeVisible()
  await page.keyboard.press("Control+p")
  await expect(
    page.getByRole("dialog", { name: "Command palette" }),
  ).toBeVisible()
  await page.keyboard.press("Escape")
  expect(done).toBe(false)
  await download
  await expect(page.getByText("Exporting Plan to PDF…")).toBeHidden()
})
