import type { Locator } from "@playwright/test"

import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(90_000)

/** The rendered frames of the sample note, in document order. */
function frames(page: import("@playwright/test").Page): Locator {
  return page
    .getByRole("article", { name: "Welcome to Rocky" })
    .getByRole("figure", { name: "Rendered Typst" })
}

test("the sample note renders as Typst frames", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")

  const rendered = frames(page)
  await expect(rendered.first()).toBeVisible({ timeout: 60_000 })
  expect(await rendered.count()).toBeGreaterThanOrEqual(5)

  // Every frame is real typeset output: an SVG with a size, whose glyphs
  // point at definitions that exist in the document.
  for (const frame of await rendered.all()) {
    const box = await frame.boundingBox()
    expect(box?.width).toBeGreaterThan(0)
    expect(box?.height).toBeGreaterThan(0)
  }
  const missingGlyphs = await page.evaluate(() =>
    [...document.querySelectorAll("[data-typst-frame] use")]
      .map((use) => use.getAttribute("xlink:href") ?? use.getAttribute("href"))
      .filter((href) => href?.startsWith("#") && !document.querySelector(href)),
  )
  expect(missingGlyphs).toEqual([])
  const glyphs = await page.locator("[data-typst-frame] use").count()
  expect(glyphs).toBeGreaterThan(0)
})

test("the sample note follows the app theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")

  const rendered = frames(page)
  await expect(rendered.first()).toBeVisible({ timeout: 60_000 })
  const lightMarkup = await rendered.first().innerHTML()

  await page.getByRole("button", { name: "Switch to dark theme" }).click()

  await expect
    .poll(() => rendered.first().innerHTML(), { timeout: 30_000 })
    .not.toBe(lightMarkup)
})
