import type { Locator, Page } from "@playwright/test"

import {
  openBrowserVault,
  readBrowserVault,
  removeBrowserVault,
  seedBrowserVault,
  sidebar,
} from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

function panel(page: Page, number: number): Locator {
  return page.getByRole("region", { name: `Panel ${number}`, exact: true })
}

async function openNote(page: Page, name: string): Promise<void> {
  await sidebar(page).getByRole("button", { name, exact: true }).click()
}

test("a reopened vault gets its panels and tabs back; a deleted note's tab is dropped", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Alpha.typ": "= Alpha\n",
    "Beta.typ": "= Beta\n",
    "Gamma.typ": "= Gamma\n",
  })
  await openBrowserVault(page)
  // Closing the profile dialog saved the default settings.
  const settings = await readBrowserVault(page, ".rocky/settings.json")

  // Alpha and Beta share the first panel; Gamma sits in a split panel.
  await openNote(page, "Alpha")
  await openNote(page, "Beta")
  await page.getByRole("button", { name: "Split panel" }).click()
  await openNote(page, "Gamma")
  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma"])

  // The layout is saved in its own file; the settings file is left alone.
  await expect
    .poll(() => readBrowserVault(page, ".rocky/layout.json"))
    .toContain("Gamma.typ")
  expect(await readBrowserVault(page, ".rocky/settings.json")).toBe(settings)

  // Beta is deleted from outside while the app is closed.
  await removeBrowserVault(page, "Beta.typ")
  await page.reload()
  await openBrowserVault(page)

  await expect(panel(page, 1).getByRole("tab")).toHaveText(["Alpha"])
  await expect(panel(page, 2).getByRole("tab")).toHaveText(["Gamma"])
  await expect(
    panel(page, 2).getByRole("tab", { name: "Gamma" }),
  ).toHaveAttribute("aria-selected", "true")
  expect(await readBrowserVault(page, ".rocky/settings.json")).toBe(settings)
})
