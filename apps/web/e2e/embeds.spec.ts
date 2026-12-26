import type { Page } from "@playwright/test"

import { openBrowserVault, seedBrowserVault, sidebar } from "./browser-vault.ts"
import { expect, test } from "./fixtures.ts"
import { splitWithTab } from "./tab-drag.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

async function openNote(page: Page, name: string): Promise<void> {
  await sidebar(page).getByRole("button", { name, exact: true }).click()
}

test("rooted imports and relative includes and images render, and the import appears under Used by", async ({
  page,
}) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": [
      '#import "/Library.typ": greet',
      "",
      '#greet("Rocky")',
      "",
      '#include "Intro.typ"',
      "",
      '#image("logo.svg")',
      "",
    ].join("\n"),
    "Library.typ": "#let greet(name) = [Hello, #name!]\n",
    "Intro.typ": "Included in Home.\n",
    "logo.svg":
      '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="red"/></svg>\n',
  })
  await openBrowserVault(page)
  await openNote(page, "Home")

  const home = page.getByRole("article", { name: "Home", exact: true })
  const frames = home.getByRole("figure", { name: "Rendered Typst" })
  // The import itself renders nothing. Its greeting renders one frame, and
  // the include and image share the next source block's frame.
  await expect(frames).toHaveCount(2, { timeout: 60_000 })
  await expect(frames.nth(1).locator("image")).toHaveCount(1)
  await expect(home.locator(".cm-lint-marker-error")).toHaveCount(0)

  await openNote(page, "Library")
  await page.getByRole("tab", { name: "Backlinks" }).click()
  const tool = page.getByRole("region", { name: "Backlinks" })
  await expect(tool.getByRole("heading", { name: "Used by" })).toBeVisible()
  await expect(
    tool.getByRole("button", { name: "Home", exact: true }),
  ).toBeVisible()
})

test("saving a dependency redraws its open dependent", async ({ page }) => {
  await page.goto("/")
  await seedBrowserVault(page, {
    "Home.typ": '#include "Dependency.typ"\n',
    "Dependency.typ": "Before the edit.\n",
  })
  await openBrowserVault(page)
  await openNote(page, "Home")

  const home = page.getByRole("article", { name: "Home", exact: true })
  const embedded = home.getByRole("figure", { name: "Rendered Typst" })
  await expect(embedded).toHaveCount(1, { timeout: 60_000 })

  await openNote(page, "Dependency")
  await splitWithTab(page, "Dependency")
  await expect(embedded).toHaveCount(1)
  const before = await embedded.innerHTML()
  const source = page.getByRole("textbox", { name: "Dependency source" })
  await source.fill("After the edit.\n")
  await expect(page.getByText("Saved", { exact: true })).toBeVisible()

  // Saving invalidates the cached dependency and recompiles Home, although
  // Home's own source did not change.
  await expect.poll(() => embedded.innerHTML()).not.toBe(before)
})
