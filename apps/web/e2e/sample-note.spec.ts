import type { Locator, Page } from "@playwright/test"

import { expect, test } from "./fixtures.ts"

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(90_000)

/** The rendered frames of the sample note, in document order. */
function frames(page: Page): Locator {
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

/**
 * The app's text colour (`--foreground`, as the body uses it) as `#rrggbb`,
 * converted by the browser itself: painted onto a canvas and read back.
 */
async function appTextColor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext("2d")
    if (!context) throw new Error("No 2D canvas")
    context.fillStyle = getComputedStyle(document.body).color
    context.fillRect(0, 0, 1, 1)
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data
    return `#${[r, g, b].map((c) => (c ?? 0).toString(16).padStart(2, "0")).join("")}`
  })
}

/** Every fill colour the frames paint with, lower-cased. */
async function frameFills(page: Page): Promise<string[]> {
  return frames(page).evaluateAll((all) => [
    ...new Set(
      all.flatMap((frame) =>
        [...frame.querySelectorAll("[fill]")].map((element) =>
          (element.getAttribute("fill") ?? "").toLowerCase(),
        ),
      ),
    ),
  ])
}

test("frames are typeset in the app theme's colours, and follow a theme switch", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await expect(frames(page).first()).toBeVisible({ timeout: 60_000 })

  const lightText = await appTextColor(page)
  expect(await frameFills(page)).toContain(lightText)

  await page.getByRole("button", { name: "Switch to dark theme" }).click()
  const darkText = await appTextColor(page)
  expect(darkText).not.toBe(lightText)

  await expect
    .poll(() => frameFills(page), { timeout: 30_000 })
    .toContain(darkText)
  expect(await frameFills(page)).not.toContain(lightText)
})
